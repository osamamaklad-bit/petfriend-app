/* Reads Noon "New Orders Received" and Amazon "you have a new order" e-mails (owner, 2026-12-24).
 * pfMailOrders(text) → [{ number, kind, date, lines: [{sku, name, qty, price}], ship, codFee, extras: [{title, price}], check }]
 * Only orders: no name, address or phone is ever read. price is null when the e-mail has none (Noon).
 * check = the amounts do not add up, a person must look. The same function is in mail-reader/Code.gs (a test compares them). */
// >>> pfMailOrders
function pfMailOrders(text) {
  var t = String(text || '').replace(/\r\n?/g, '\n').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u00ad\ufeff\u034f]/g, '').replace(/[\u00a0\u2007\u202f]/g, ' ');
  var out = [], r2 = function (n) { return Math.round(n * 100) / 100; };
  var iso = function (s) {
    var m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s);
    if (m) return m[0];
    m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/.exec(s);    // day first, as in Egypt
    return m && +m[2] <= 12 && +m[1] <= 31 ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : '';
  };
  var money = function (s) {       // "EGP 1,250.00", "-EGP 64.00"; null when it is not an amount
    var m = /^([-\u2212]?)\s*(?:EGP|E£|LE|ج\.م\.?)\s*([-\u2212]?)\s*(\d[\d,]*(?:\.\d+)?)$/i.exec(String(s).trim());
    return m ? r2((m[1] || m[2] ? -1 : 1) * Number(m[3].replace(/,/g, ''))) : null;
  };
  var add = function (o) { if (!out.some(function (x) { return x.number === o.number; })) out.push(o); };

  // ----- Amazon: "Label: value" lines under "Order ID:" -----
  var lines = t.split('\n').map(function (l) { return l.replace(/^[>\s|]+|[\s|]+$/g, '').replace(/\*/g, '').trim(); }).filter(Boolean);
  var label = /^([A-Za-z][A-Za-z '()\/-]{0,45}?)\s*:\s*(.*)$/, o = null, item = null;
  var end = function () {
    if (!o || !o.toShip) return;         // another Amazon e-mail that only names an order (a return, a message)
    var ls = o.lines, sum = function (by) { return ls.reduce(function (s, l) { return s + (l.price || 0) * (by ? l.qty : 1); }, 0); };
    var rest = (o.ship || 0) + (o.codFee || 0) + o.fees + o.extras.reduce(function (s, x) { return s + x.price; }, 0);
    var near = function (a) { return o.earn !== null && Math.abs(a + rest - o.earn) < 0.02; };
    var several = ls.some(function (l) { return l.qty > 1; });
    if (!near(sum(true))) {              // is the price for one piece or for the whole line? what the seller earns tells
      if (several && near(sum(false))) ls.forEach(function (l) { if (l.price !== null) l.price = r2(l.price / l.qty); });
      else if (o.earn !== null || several) o.check = true;
    }
    if (ls.some(function (l) { return l.price === null || !l.qtySeen; }) || o.extras.some(function (x) { return x.price < 0; })) o.check = true;
    add({ number: o.number, kind: 'amazon', date: o.date, lines: ls.map(function (l) { return { sku: l.sku, name: l.name, qty: l.qty, price: l.price }; }),
      ship: o.ship, codFee: o.codFee, extras: o.extras.filter(function (x) { return x.price > 0; }), check: !!o.check });
  };
  for (var i = 0; i < lines.length; i++) {
    var m = label.exec(lines[i]);
    if (!m) continue;
    var k = m[1].toLowerCase(), v = m[2].trim();
    if (!v && lines[i + 1] && !label.test(lines[i + 1])) v = lines[++i];     // the value on the next line
    if (k === 'order id') {
      end(); item = null;
      var no = /^(\d{3}-\d{7}-\d{7})(?!\d)/.exec(v);
      o = no ? { number: no[1], date: '', lines: [], ship: null, codFee: null, extras: [], fees: 0, earn: null } : null;
      continue;
    }
    if (!o) continue;
    var line = function () { if (!item) { item = { sku: '', name: '', qty: 1, price: null }; o.lines.push(item); } return item; };
    var amount = money(v);
    if (k === 'order date') o.date = iso(v);
    else if (k === 'ship by' || k === 'please ship this order using') o.toShip = true;
    else if (k === 'item') { item = null; line().name = v; }
    else if (k === 'sku') { if (item && item.sku) item = null; line().sku = v; }
    else if (k === 'quantity') { var q = Number(v.replace(/,/g, '')); if (q >= 1 && q === Math.floor(q)) { line().qty = q; item.qtySeen = true; } }
    else if (amount === null) continue;
    else if (k === 'price') line().price = amount;
    else if (k === 'shipping') o.ship = r2((o.ship || 0) + amount);
    else if (k === 'amazon fees') o.fees = r2(o.fees - Math.abs(amount));
    else if (k === 'your earnings') o.earn = r2((o.earn || 0) + amount);
    else if (/\bcod\b|cash|collect/.test(k)) o.codFee = r2((o.codFee || 0) + amount);
    else if (!/total/.test(k)) o.extras.push({ title: m[1].trim().slice(0, 100), price: amount });
  }
  end();

  // ----- Noon: a table Item | Partner SKU | Order Number | Received On | Estimated Shipping Date -----
  if (/Partner SKU|رمز SKU/i.test(t) && /Estimated\s+Shipping\s+Date|تاريخ\s+الشحن\s+المتوقع/i.test(t)) {
    var cells = t.replace(/\*/g, '').split(/[|\t\n]/).map(function (c) { return c.replace(/^[>\s]+/, '').trim(); }).filter(function (c) { return c && !/^[-: ]+$/.test(c); });
    var part = 0, used = -1, by = {};     // the table is there several times (English, Arabic, phone): only the first one counts
    cells.forEach(function (c, i) {
      if (/^(partner sku|رمز sku لدى الشريك)$/i.test(c)) { part++; return; }
      if (!/^N[A-Z]{3,5}\d{8,14}$/i.test(c) || !/^\d{4}-\d\d-\d\d/.test(cells[i + 1] || '') || (used !== -1 && used !== part)) return;
      used = part;
      var n = c.toUpperCase(), sku = cells[i - 1] || '', x = by[n];
      if (!/^\S{2,60}$/.test(sku) || !/\d/.test(sku)) sku = '';
      if (!x) x = by[n] = { number: n, kind: 'noon', date: iso(cells[i + 1]), lines: [], ship: null, codFee: null, extras: [], check: false };
      var same = sku && x.lines.filter(function (l) { return l.sku === sku; })[0];
      if (same) same.qty++; else x.lines.push({ sku: sku, name: cells[i - 2] || '', qty: 1, price: null });
    });
    Object.keys(by).forEach(function (n) { add(by[n]); });
  }
  return out;
}
// <<< pfMailOrders
