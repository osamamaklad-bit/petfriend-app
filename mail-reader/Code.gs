/* PetFriend: reader of Noon / Amazon order e-mails (owner, 2026-12-24).
 *
 * A SEPARATE Apps Script project, in the Google account whose mailbox gets the order e-mails: the live app never needs the
 * permission to read mail, and nothing here can stop it. It can only READ mail (gmail.readonly), looks only at e-mails from
 * Noon and Amazon, and sends the app only: order number, date, SKU, product name, quantity and amounts.
 * Nothing is made in Shopify: the orders wait in the app for a person to review them.
 *
 * Setup (once): see README, "Orders from e-mails". Run install, copy the key from the log into the app:
 * Settings > "Order e-mail reader". Run uninstall to stop it.
 */
const APP_URL = 'https://script.google.com/macros/s/AKfycbxCt3AtTpBYGvVmicXQqvrPXNKkVCU82GdjSPIo5SWBfdD5N9b7wbByvUmCwR_fF6rv/exec';   // config.js, PF_API_URL
const EVERY_MINUTES = 15;
const FROM = /@(?:[\w-]+\.)*(?:noon\.com|amazon\.eg|amazon\.com)$/i;      // the real sender; Gmail's automatic forwarding keeps it
const FIND = '(from:noon.com OR from:amazon.eg OR from:amazon.com) newer_than:3d';
const P = PropertiesService.getScriptProperties();

/** Makes the key (first time), writes it in the log and starts the timer. Only e-mails from now on are sent. */
function install() {
  if (!P.getProperty('KEY')) P.setProperty('KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  if (!P.getProperty('START')) P.setProperty('START', String(Date.now()));
  uninstall();
  ScriptApp.newTrigger('readMail').timeBased().everyMinutes(EVERY_MINUTES).create();
  Logger.log('المفتاح (الصقه في التطبيق: الإعدادات > قارئ إيميلات الطلبات):');
  Logger.log(P.getProperty('KEY'));
}
function uninstall() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'readMail') ScriptApp.deleteTrigger(t); });
}

/** The timer. An e-mail is marked as read here only after the app has its orders, so a failure is tried again next time. */
function readMail(e) {
  // the timer rests from 23:00 to 08:00 Cairo (owner, 2026-12-24): the night's e-mails are read in the morning. Run by hand, it always reads.
  if (e && e.triggerUid) {
    const h = Number(Utilities.formatDate(new Date(), 'Africa/Cairo', 'H'));
    if (h >= 23 || h < 8) return;
  }
  const start = Number(P.getProperty('START') || 0), seen = JSON.parse(P.getProperty('SEEN') || '[]'), done = [], orders = [];
  const ids = ((Gmail.Users.Messages.list('me', { q: FIND, maxResults: 100 }) || {}).messages || []).map(function (m) { return m.id; });
  ids.filter(function (id) { return seen.indexOf(id) === -1; }).slice(0, 40).forEach(function (id) {
    const m = Gmail.Users.Messages.get('me', id, { format: 'full' });
    done.push(id);
    if (Number(m.internalDate) < start || !FROM.test(sender(m))) return;
    pfMailOrders(body(m.payload)).forEach(function (o) { orders.push(o); });
  });
  // no orders: the app only hears every 3 hours that the reader works
  if (orders.length || Date.now() - Number(P.getProperty('TOLD') || 0) > 3 * 36e5) {
    send(orders);
    P.setProperty('TOLD', String(Date.now()));
  }
  if (done.length) P.setProperty('SEEN', JSON.stringify(ids.filter(function (id) { return seen.indexOf(id) !== -1 || done.indexOf(id) !== -1; })));
}
function send(orders) {
  const res = UrlFetchApp.fetch(APP_URL, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'mailOrders', key: P.getProperty('KEY'), orders: orders }) });
  let j = {};
  try { j = JSON.parse(res.getContentText()); } catch (e) { /* a web page: the app is not reachable */ }
  if (!j.ok) throw new Error('The app did not take the orders (HTTP ' + res.getResponseCode() + '): ' + (j.error || 'no answer'));
}
function sender(m) {
  const h = (m.payload.headers || []).filter(function (x) { return x.name.toLowerCase() === 'from'; })[0], v = h ? h.value.trim() : '';
  const a = /<([^<>]+)>$/.exec(v);
  return (a ? a[1] : v).trim();
}
/** The text of an e-mail: its HTML part (tables kept as cells), else the plain one. */
function body(part) {
  const all = { html: '', text: '' };
  (function walk(p) {
    if (!p) return;
    const data = p.body && p.body.data;
    if (data && !p.filename && /^text\/(html|plain)/i.test(p.mimeType || '')) {
      const bytes = typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;     // the Gmail service gives bytes
      all[/html/i.test(p.mimeType) ? 'html' : 'text'] += Utilities.newBlob(bytes).getDataAsString('UTF-8') + '\n';
    }
    (p.parts || []).forEach(walk);
  })(part);
  return all.html ? htmlText(all.html) : all.text;
}
function htmlText(html) {
  return String(html).replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ').replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)\s*>/gi, '\n').replace(/<\/t[dh]\s*>/gi, '\t').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ').replace(/&#(\d+);/g, function (m, n) { return String.fromCodePoint(+n); }).replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCodePoint(parseInt(n, 16)); })
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&amp;/gi, '&').replace(/[ ]*\n[ ]*/g, '\n');
}

// The same function as orders/market-mail.js (tests/server-test.js checks it is identical): change it there and copy it here.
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
