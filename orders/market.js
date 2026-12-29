/* Shopify orders from Noon / Amazon e-mails (owner, 2026-12-24). Loaded by orders/index.html.
 *
 * pfMarketFile(api) opens the window: 1. the orders the server got from e-mails (mail-reader/Code.gs), 2. every order for
 * review, with custom items (Amazon "COD fee") and custom shipping ("Amazon Shipping"), 3. "Create", one order after the other.
 * No file upload or pasting of orders (owner, 2026-12-28). The only file read here is Noon's price file (noon-prices.js).
 * Resolves true when at least one order was made.
 */
(function () {
  'use strict';
  var T = function (s) { return window.pfT ? window.pfT(s) : s; };
  var NAMES = { noon: 'Noon', amazon: 'Amazon' };

  // ---------- reading the file ----------
  /** The one marketplace number in a cell, or null (the same forms as marketNumbers_ on the server). */
  function numberIn(v) {
    var t = String(v == null ? '' : v).toUpperCase();
    var m = /(?:^|[^A-Z0-9])(N[A-Z]{3,5}\d{8,14})(?![A-Z0-9])/.exec(t);
    if (m) return { number: m[1], kind: 'noon' };
    m = /(?:^|[^0-9-])(\d{3}-\d{7}-\d{7})(?![0-9-])/.exec(t);
    return m ? { number: m[1], kind: 'amazon' } : null;
  }
  function decode(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf);
    if (b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1256').decode(buf); }
  }
  /** CSV / tab-separated text → rows of cells. */
  function textRows(text) {
    text = String(text).replace(/^\uFEFF/, '');
    var head = text.split(/\r?\n/).slice(0, 5).join('\n');
    var sep = ['\t', ';', ','].map(function (c) { return [c, head.split(c).length]; }).sort(function (a, b) { return b[1] - a[1]; })[0][0];
    if (head.indexOf('\t') !== -1) sep = '\t';
    if (sep === '\t') {    // Amazon's reports: no quoting, a product name may hold a single "
      return text.split(/\r?\n/).map(function (l) { return l.split('\t').map(function (c) { return c.replace(/^"([\s\S]*)"$/, '$1').replace(/""/g, '"').trim(); }); });
    }
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"' && !cell) q = true;
      else if (ch === sep) { row.push(cell.trim()); cell = ''; }
      else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
      else if (ch !== '\r') cell += ch;
    }
    row.push(cell.trim()); rows.push(row);
    return rows;
  }
  /** The files inside a .xlsx (a zip): { name: text }. Only the sheets and the shared texts are unpacked. */
  async function unzip(buf) {
    var v = new DataView(buf), u = new Uint8Array(buf), end = -1, out = {}, dec = new TextDecoder();
    for (var i = u.length - 22; i >= 0 && i > u.length - 70000; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('This file could not be read. Save it as CSV or XLSX and try again.');
    var n = v.getUint16(end + 10, true), p = v.getUint32(end + 16, true), total = 0;
    for (var k = 0; k < n; k++) {
      var how = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), real = v.getUint32(p + 24, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
      var name = dec.decode(u.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      if (!/^xl\/(worksheets\/[^/]+|sharedStrings)\.xml$/.test(name)) continue;
      if ((total += real) > 60e6) throw new Error('The file is too large. Export fewer days.');
      var from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), data = u.subarray(from, from + size);
      if (how === 8) {
        if (!window.DecompressionStream) throw new Error('This device cannot read XLSX files. Save the file as CSV and try again.');
        out[name] = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      } else out[name] = dec.decode(data);
    }
    return out;
  }
  async function xlsxRows(buf) {
    var files = await unzip(buf), xml = function (t) { return new DOMParser().parseFromString(t, 'application/xml'); };
    var texts = function (el) {   // the letters of a cell, without the Japanese reading hints
      return [].filter.call(el.getElementsByTagName('t'), function (t) { return t.parentNode.nodeName !== 'rPh'; }).map(function (t) { return t.textContent; }).join('');
    };
    var shared = files['xl/sharedStrings.xml'] ? [].map.call(xml(files['xl/sharedStrings.xml']).getElementsByTagName('si'), texts) : [];
    var best = [], most = -1;
    Object.keys(files).filter(function (n) { return /worksheets/.test(n); }).sort().forEach(function (n) {   // the sheet with the orders in it
      var rows = [].map.call(xml(files[n]).getElementsByTagName('row'), function (r) {
        var row = [];
        [].forEach.call(r.getElementsByTagName('c'), function (c) {
          var ref = /^[A-Z]+/.exec(c.getAttribute('r') || ''), col = row.length, t = c.getAttribute('t'), val = c.getElementsByTagName('v')[0];
          if (ref) { col = 0; for (var i = 0; i < ref[0].length; i++) col = col * 26 + ref[0].charCodeAt(i) - 64; col--; }
          if (col > 500) return;
          row[col] = t === 's' ? shared[+val.textContent] || '' : t === 'inlineStr' ? texts(c) : val ? val.textContent : '';
        });
        for (var i = 0; i < row.length; i++) row[i] = String(row[i] == null ? '' : row[i]).trim();
        return row;
      });
      var hits = rows.filter(function (r) { return r.some(numberIn); }).length;
      if (hits > most) { most = hits; best = rows; }
    });
    return best;
  }
  async function fileRows(file) {
    if (file.size > 20e6) throw new Error('The file is too large. Export fewer days.');
    var buf = await file.arrayBuffer(), b = new Uint8Array(buf.slice(0, 4));
    if (b[0] === 0x50 && b[1] === 0x4B) return xlsxRows(buf);
    if (b[0] === 0xD0 && b[1] === 0xCF) throw new Error('Old Excel files (.xls) cannot be read. Save it as XLSX or CSV and try again.');
    return textRows(decode(buf));
  }

  var ymd = function (d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };

  // Amazon's amounts (owner, 2026-12-28): the cash on delivery fee is always 12, whatever amount an e-mail seems to give
  var COD_TITLE = 'COD fee', COD_FEE = 12, SHIP_TITLE = 'Amazon Shipping', SHIP_PRICE = 26;

  // ---------- the window ----------
  var css = '.mkt{width:min(720px,calc(100vw - 16px));max-height:calc(100dvh - 16px)}' +
    '.mkt .btn{font:inherit;font-weight:700;min-height:44px;padding:9px 14px;border-radius:10px;border:2px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}' +
    '.mkt .btn.big{width:100%;font-size:17px;padding:13px;border-color:var(--accent);background:var(--accent);color:var(--on)}' +
    '.mkt textarea{width:100%;box-sizing:border-box;min-height:74px;font:14px/1.4 ui-monospace,monospace;padding:8px 10px;border:2px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink)}' +
    '.mkt select{font:inherit;min-height:44px;width:100%;margin-top:5px;border:2px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink);padding:6px}' +
    '.mkt input{font-size:16px;min-height:44px;box-sizing:border-box;padding:8px 10px;border-color:var(--line);background:var(--card)}' +
    '.mkt .grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 10px}.mkt .grid input{width:100%;min-width:0;padding:8px 6px}.mkt fieldset{border:2px solid var(--line);border-radius:12px;padding:10px 12px 0;margin:14px 0;min-width:0}' +
    '.mkt legend{font-weight:700;padding:0 6px}.mkt details{margin:14px 0}.mkt summary{font-weight:700;min-height:40px;cursor:pointer}' +
    '.mkt .msg2{border-radius:10px;padding:10px 12px;margin:0 0 12px;font-weight:600;white-space:pre-line;overflow-wrap:anywhere}.mkt .msg2.bad{background:var(--bad-bg);color:var(--bad)}' +
    '.mkt .msg2.warn{background:var(--warn-bg);color:var(--warn)}.mkt .msg2.good{background:var(--ok-bg);color:var(--ok)}.mkt .msg2.info{background:var(--soft);color:var(--ink)}' +
    '.mkt .o{border:2px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 10px}.mkt .o.on{border-color:var(--accent)}.mkt .o.done{border-color:var(--ok);background:var(--done-bg)}.mkt .o.stop{border-color:var(--bad)}' +
    '.mkt .top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0;font-size:16px;color:var(--ink);min-height:40px;cursor:pointer}.mkt .top input{flex:none;width:24px;min-height:24px;height:24px;margin:0;accent-color:var(--accent)}' +
    '.mkt .o .top b{overflow-wrap:anywhere}.mkt .o .top small{color:var(--muted);font-weight:400}.mkt .tag{font-size:12px;font-weight:700;padding:3px 9px;border-radius:99px;background:#feee00;color:#1f1f1f}.mkt .tag.amazon{background:#ffd699}' +
    '.mkt .l{display:grid;grid-template-columns:44px minmax(0,1fr);gap:8px;align-items:center;border-top:1px solid var(--line);padding:8px 0}.mkt .l img,.mkt .l .no{width:44px;height:44px;border-radius:8px;object-fit:cover;background:var(--soft)}' +
    '.mkt .l .n{font-weight:600;font-size:15px;overflow-wrap:anywhere}.mkt .l small{display:block;color:var(--muted);font-size:13px}.mkt small.w{color:var(--warn);font-weight:700}' +
    '.mkt .nums{grid-column:1/-1;display:flex;gap:8px;align-items:center}.mkt .nums label{flex:1;margin:0;display:flex;align-items:center;gap:6px;min-width:0}.mkt .nums input{width:100%;-moz-appearance:textfield;appearance:textfield}.mkt .nums input::-webkit-inner-spin-button,.mkt .x2 input::-webkit-inner-spin-button{appearance:none;margin:0}.mkt .nums label:first-child{flex:0 1 38%}' +
    '.mkt .x2{display:flex;gap:6px;align-items:center;padding:6px 0;border-top:1px solid var(--line)}.mkt .x2 input:first-child{flex:2}.mkt .x2 input{flex:1;min-width:0}.mkt .x2 .x{flex:none;width:44px;min-height:44px;border:0;background:transparent;color:var(--muted);font-size:17px;cursor:pointer}.mkt .x2 .sp{flex:none;width:44px}' +
    '.mkt .cap{font-size:13px;color:var(--muted);font-weight:600;padding-top:6px}.mkt .add{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}.mkt .add .btn{font-size:14px;min-height:40px;padding:6px 12px}' +
    '.mkt .sum{display:flex;justify-content:space-between;font-weight:700;padding-top:8px}.mkt .b{flex-wrap:wrap}@media (max-width:520px){.mkt #mktGo{flex:1 1 100%}.mkt .b .c{flex:1}.mkt .x2 input,.mkt .nums input{padding:8px 7px}.mkt .x2 .x{width:40px}}';
  css += '.mkt h3{font-size:16px;margin:16px 0 8px}.mkt .btn.small{font-size:14px;min-height:40px;padding:5px 12px;margin-top:6px}.mkt .find{grid-column:1/-1;min-width:0}.mkt .find .btn.hit{display:block;width:100%;text-align:start;margin-top:6px;overflow-wrap:anywhere}';
  function el(tag, cls, text, parent) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; if (parent) parent.appendChild(e); return e; }
  function data(e, text) { e.setAttribute('data-no-i18n', ''); e.textContent = text; return e; }
  /** A typed amount as "149.50": Arabic digits and the comma or ٫ some keyboards give for the point; '' = not an amount. */
  function typed(v) {
    var t = String(v).replace(/[٠-٩]/g, function (d) { return d.charCodeAt(0) - 1632; }).replace(/[۰-۹]/g, function (d) { return d.charCodeAt(0) - 1776; })
      .replace(/[\s\u200e\u200f\u061c]/g, '').replace(/٫/g, '.').replace(/[,،](?=\d{0,2}$)/, '.');
    return /^(\d+\.?\d*|\.\d+)$/.test(t) ? t : '';
  }
  // 'money' is a text box: a number box shows no point on some phone keyboards and drops a comma (owner, 2026-12-29)
  function input(parent, type, value, label, fn) {
    var i = document.createElement('input'), money = type === 'money'; i.type = money ? 'text' : type; i.value = value == null ? '' : value; i.setAttribute('aria-label', label);
    if (type === 'number') { i.min = 0; i.inputMode = 'numeric'; i.dir = 'ltr'; }
    if (money) { i.inputMode = 'decimal'; i.dir = 'ltr'; i.autocomplete = 'off'; }
    if (type === 'text') i.dir = 'auto';
    i.addEventListener('input', function () { fn(money ? typed(i.value) : i.value); }); parent.appendChild(i); return i;
  }
  var r2 = function (n) { return Math.round(n * 100) / 100; };
  var amount = function (v) { return v === '' || v == null || !(Number(v) >= 0) ? NaN : Number(v); };

  window.pfMarketFile = function (api) {
    if (window.pfSettingsStyle) window.pfSettingsStyle();
    if (!document.getElementById('mkt-css')) { var st = el('style'); st.id = 'mkt-css'; st.textContent = css; document.head.appendChild(st); }
    var read = null, orders = [], busy = false, made = 0, mail = null;

    return new Promise(function (resolve) {
      var d = el('dialog', 'pfset mkt'), form = el('form', '', '', d);
      form.addEventListener('submit', function (e) { e.preventDefault(); });
      d.addEventListener('cancel', function (e) { if (busy) e.preventDefault(); });
      d.addEventListener('close', function () { d.remove(); resolve(made > 0 || (mail && mail.changed)); });
      document.body.appendChild(d); start(); d.showModal();

      function head(title) { form.innerHTML = ''; el('h2', '', title, form); }
      function message(text, kind) {
        var m = form.querySelector('.msg2.main') || form.insertBefore(el('div', 'msg2 main'), form.children[1]);
        m.className = 'msg2 main ' + kind; m.setAttribute('role', 'status'); m.textContent = text; m.scrollIntoView({ block: 'nearest' });
      }

      // ----- 1. the window -----
      function start(err) {
        head('Noon / Amazon orders');
        if (err) message(err, 'bad');
        fromMail();
        var np = el('button', 'btn', '🏷 Noon prices', form); np.type = 'button'; np.id = 'mktPrices'; np.style.cssText = 'width:100%;margin-top:12px'; np.addEventListener('click', function () { prices(); });
        var bar = el('div', 'b', '', form);
        var c = el('button', 'c', 'Close', bar); c.type = 'button'; c.addEventListener('click', function () { d.close(); });
      }
      // ----- orders read from e-mails: they wait on the server (mail-reader/Code.gs sends them) -----
      function readMail(list) { read = list; check(); }
      function fromMail() {
        var box = el('div', '', '', form); box.id = 'mktMail';
        var show = function () {
          box.innerHTML = ''; el('h3', '', 'From e-mails', box);
          if (mail.error) { el('div', 'msg2 bad', mail.error, box); var a = el('button', 'btn', 'Try again', box); a.type = 'button'; a.addEventListener('click', function () { mail = null; ask(); }); return; }
          if (!mail.connected) { el('span', 'hint', 'The e-mail reader is not connected yet: Settings, then Order e-mail reader.', box); return; }
          if (mail.orders.length) {
            var b = el('button', 'btn big', '📧 ' + (mail.orders.length === 1 ? 'Review 1 order from e-mails' : 'Review ' + mail.orders.length + ' orders from e-mails'), box); b.type = 'button'; b.id = 'mktMailGo';
            b.addEventListener('click', function () { readMail(mail.orders); });
          } else el('div', 'msg2 info', 'No new orders from e-mails.', box);
          var at = mail.last ? new Date(mail.last) : null;
          if (!at || Date.now() - at > 15 * 36e5) el('div', 'msg2 warn', 'The e-mails have not been read for a long time. Check the e-mail reader script.', box).style.marginTop = '8px';
        };
        var ask = function () {
          box.innerHTML = ''; el('h3', '', 'From e-mails', box); el('span', 'hint', 'Loading...', box);
          api({ action: 'marketMailList' }).then(function (r) { mail = { orders: r.orders, last: r.last, connected: r.connected, changed: mail && mail.changed }; }, function (e) { mail = { error: e.message, orders: [] }; })
            .then(function () { if (box.isConnected) show(); });
        };
        if (mail && !mail.stale) show(); else ask();
      }
      /** Noon's price file: its prices for the orders, and new prices for Noon (noon-prices.js). */
      function prices(list) {
        window.pfNoonPrices({ form: form, el: el, data: data, input: input, api: api, head: head, message: message, fileRows: fileRows, rows: list,
          today: function () { return ymd(new Date()); }, day: function (at) { return ymd(new Date(at)); }, back: function () { start(); } });
      }
      // ----- 2. the orders, checked with Shopify -----
      async function check() {
        if (busy) return;
        if (!read.length) return start();
        busy = true; head('Noon / Amazon orders'); message('Checking the orders with Shopify...', 'info');
        try {
          var skus = []; read.forEach(function (o) { o.lines.forEach(function (l) { if (l.sku && skus.indexOf(l.sku) === -1) skus.push(l.sku); }); });
          var a = await api({ action: 'marketPreview', numbers: read.map(function (o) { return o.number; }), skus: skus });
          orders = read.map(function (o) {
            var x = { number: o.number, kind: o.kind, date: o.date, exists: a.orders[o.number] || '', check: o.check, custom: [], shipping: { title: '', price: '' } };
            var last = (a.last || {})[o.kind] || {};
            x.lines = o.lines.map(function (l) {
              var n = { sku: l.sku, name: l.name, qty: l.qty, price: l.price, noPrice: l.price === null, last: last, noon: o.kind === 'noon' ? noonPrice((a.prices || {})[l.sku], o.date) : null };
              setItem(n, (l.sku && a.skus[l.sku]) || { error: l.sku ? 'missing' : 'none' });
              return n;
            });
            (o.extras || []).forEach(function (c) { x.custom.push({ title: c.title, price: c.price }); });
            if (o.kind === 'amazon') {
              // neither is on every order (owner, 2026-12-24): only when the e-mail shows it, or added by hand below
              if (o.codFee) x.custom.push({ title: COD_TITLE, price: COD_FEE });
              if (o.ship) x.shipping = { title: SHIP_TITLE, price: o.ship };
            } else if (o.ship) x.shipping = { title: 'Noon Shipping', price: o.ship };
            x.loose = (a.loose || []).filter(function (l) { return l.kind === o.kind; });
            settle(x);
            return x;
          });
          busy = false; review();
        } catch (e) { busy = false; start(e.message); }
      }
      /** The price on Noon on the day of the order, from Noon's price file: the sale price on the days of the sale. */
      function noonPrice(p, date) {
        if (!p) return null;
        var on = date || ymd(new Date()), sale = p.sale !== null && p.from <= on && on <= p.to;
        return { price: sale ? p.sale : p.price, sale: sale, at: ymd(new Date(p.at)) };
      }
      /** The Shopify product of a line, or why there is none. */
      function setItem(l, v) {
        l.v = v.error ? null : v;
        l.err = v.error === 'none' ? 'A product of this order has no SKU' : v.error === 'missing' ? 'This SKU is not in Shopify: ' + l.sku : v.error ? 'This SKU is on more than one product in Shopify: ' + l.sku : '';
        if (l.v && l.noPrice && l.noon) l.price = l.noon.price;
        else if (l.v && l.noPrice) { l.wasLast = l.v.variantId in l.last; l.price = l.wasLast ? l.last[l.v.variantId] : l.v.price; }
      }
      /** What stops an order, an order typed by hand that may be the same one, and whether it starts ticked. */
      function settle(o) {
        o.stop = o.lines.length ? o.lines.filter(function (l) { return l.err; }).map(function (l) { return l.err; }) : ['The products of this order could not be read. Open the e-mail.'];
        var want = {}, has = function (q) { return Object.keys(want).length === Object.keys(q).length && Object.keys(want).every(function (id) { return q[id] === want[id]; }); };
        o.lines.forEach(function (l) { if (l.v) want[l.v.variantId] = (want[l.v.variantId] || 0) + Number(l.qty); });
        o.maybe = o.exists || o.stop.length || !o.date ? [] : o.loose.filter(function (x) {
          var gap = (new Date(ymd(new Date(x.createdAt)) + 'T00:00') - new Date(o.date + 'T00:00')) / 864e5;
          return gap > -0.5 && gap < 3.5 && has(x.qty);
        }).map(function (x) { return x.name; });
        o.on = !o.exists && !o.stop.length && !o.check && !o.maybe.length;
      }
      function review(quiet) {
        var on = orders.filter(function (o) { return o.on; }).length;
        head('Review before creating');
        var notes = [], have = orders.filter(function (o) { return o.exists; }).length;
        if (have) notes.unshift('Already in Shopify: ' + have);
        if (notes.length) el('div', 'msg2 info', notes.map(T).join('\n'), form);
        var some = function (kind, fn) { return orders.some(function (o) { return o.kind === kind && !o.exists && (!fn || fn(o)); }); };
        if (some('noon')) el('div', 'msg2 warn', 'Noon e-mails show no price and no quantity. Check them before creating.', form);
        if (some('amazon', function (o) { return !o.custom.some(function (c) { return c.title === COD_TITLE; }); })) el('div', 'msg2 warn', 'No cash on delivery fee was found in some Amazon e-mails. Tap "＋ Cash on delivery fee" on the orders that have it.', form);
        var list = el('div', '', '', form); list.id = 'mktList';
        // what needs a look first, then the ones to create, then the ones already there
        var rank = function (o) { return o.stop.length && !o.exists ? 0 : o.exists ? 2 : 1; };
        orders.slice().sort(function (a, b) { return rank(a) - rank(b); }).forEach(function (o) { list.appendChild(card(o)); });
        var bar = el('div', 'b', '', form);
        var c = el('button', 'c', 'Back', bar); c.type = 'button'; c.addEventListener('click', function () { if (busy) return; if (mail) mail.stale = true; start(); });
        var x = el('button', 'c', 'Close', bar); x.type = 'button'; x.addEventListener('click', function () { if (!busy) d.close(); });
        var ok = el('button', 'ok', '', bar); ok.type = 'button'; ok.id = 'mktGo'; ok.addEventListener('click', create);
        count(on);
        if (!quiet) d.scrollTop = 0;
      }
      function count() {
        var n = orders.filter(function (o) { return o.on; }).length, b = form.querySelector('#mktGo');
        if (b) { b.textContent = n === 1 ? 'Create 1 order' : 'Create ' + n + ' orders'; b.disabled = !n || busy; }
      }
      function total(o) {
        return r2(o.lines.reduce(function (s, l) { return s + amount(l.price) * amount(l.qty); }, 0) + o.custom.reduce(function (s, c) { return s + amount(c.price); }, 0) +
          (String(o.shipping.title).trim() ? amount(o.shipping.price) : 0));
      }
      function card(o) {
        var box = el('div', 'o' + (o.exists ? ' done' : o.stop.length ? ' stop' : o.on ? ' on' : '')), open = !o.exists && !o.stop.length;
        box.dataset.no = o.number; o.box = box;
        var redraw = function () { var n = card(o); box.replaceWith(n); count(); return n; };
        var top = el('label', 'top', '', box);
        if (open) { var t = el('input', '', '', top); t.type = 'checkbox'; t.checked = o.on; t.addEventListener('change', function () { o.on = t.checked; box.classList.toggle('on', o.on); count(); }); }
        el('span', 'tag ' + o.kind, NAMES[o.kind], top);
        var no = data(el('b', '', '', top), o.number); no.dir = 'ltr';
        if (o.date) data(el('small', '', '', top), o.date).dir = 'ltr';
        if (o.exists) { el('div', 'msg2 good', (o.made ? 'Created in Shopify: ' : 'Already in Shopify: ') + o.exists, box).style.margin = '6px 0 0'; return box; }
        o.stop.forEach(function (s) { el('div', 'msg2 bad', s, box).style.margin = '6px 0'; });
        if (o.check) el('div', 'msg2 warn', 'The amounts in the e-mail do not add up. Check the price and the quantity.', box).style.margin = '6px 0';
        if (o.maybe.length) el('div', 'msg2 warn', 'Maybe already made by hand: ' + o.maybe.join(', '), box).style.margin = '6px 0';
        if (o.error) el('div', 'msg2 bad', o.error, box).style.margin = '6px 0';
        var sum;
        var tot = function () { if (!sum) return; var n = total(o); sum.textContent = isNaN(n) ? '—' : n.toFixed(2); };
        o.lines.forEach(function (l) {
          var r = el('div', 'l', '', box);
          if (l.v && /^https:\/\/|^data:image\//.test(l.v.image)) { var im = el('img', '', '', r); im.src = l.v.image; im.alt = ''; } else el('div', 'no', '', r);
          var w = el('div', '', '', r); data(el('div', 'n', '', w), l.v ? l.v.title : l.name || l.sku || '—').dir = 'auto';
          if (l.sku) data(el('small', '', '', w), 'SKU ' + l.sku + (l.v && l.v.sku && l.v.sku !== l.sku ? ' = ' + l.v.sku : '')).dir = 'ltr';
          if (!o.exists && l.sku && (!l.v || l.v.chosen || l.v.guessed)) chooser(l, w, r);
          if (!l.v) return;
          if (l.noPrice) el('small', 'w', l.noon ? (l.noon.sale ? 'The sale price in Noon\'s price file, saved on ' : 'The price in Noon\'s price file, saved on ') + l.noon.at : l.wasLast ? 'No price given: this is the price of the last order. Check it.' : 'No price given: this is the price in Shopify. Check it.', w);
          if (l.v.stock !== null && l.v.stock < l.qty) el('small', 'w', 'Stock in Shopify: ' + l.v.stock, w);
          if (l.price !== l.v.price) el('small', 'w', 'Price in Shopify: ' + l.v.price, w);
          if (!open) return;
          var n = el('div', 'nums', '', r);
          var q = el('label', '', '', n); el('span', '', 'Quantity', q); input(q, 'number', l.qty, 'Quantity', function (v) { l.qty = v === '' ? '' : Number(v); tot(); }).step = 1;
          var p = el('label', '', '', n); el('span', '', 'Piece price', p); input(p, 'money', l.price, 'Piece price', function (v) { l.price = v === '' ? '' : Number(v); tot(); });
        });
        if (!open && o.exists) return box;
        if (open && o.custom.length) el('div', 'cap', 'Custom items', box);
        if (open) o.custom.forEach(function (c, i) {
          var r = el('div', 'x2 custom', '', box);
          input(r, 'text', c.title, 'Name of the custom item', function (v) { c.title = v; });
          input(r, 'money', c.price, 'Amount', function (v) { c.price = v; tot(); });
          var x = el('button', 'x', '✕', r); x.type = 'button'; x.setAttribute('aria-label', 'Remove');
          x.addEventListener('click', function () { o.custom.splice(i, 1); redraw(); });
        });
        if (open && (o.showShip || String(o.shipping.title).trim())) {
          el('div', 'cap', 'Shipping', box);
          var s = el('div', 'x2 ship', '', box);
          input(s, 'text', o.shipping.title, 'Name of the shipping', function (v) { o.shipping.title = v; tot(); });
          input(s, 'money', o.shipping.price, 'Amount', function (v) { o.shipping.price = v; tot(); });
          var y = el('button', 'x', '✕', s); y.type = 'button'; y.setAttribute('aria-label', 'Remove');
          y.addEventListener('click', function () { o.shipping = { title: '', price: '' }; o.showShip = false; redraw(); });
        }
        var add = el('div', 'add', '', box);
        var more = function (text, fn) { var b = el('button', 'btn', text, add); b.type = 'button'; b.addEventListener('click', fn); };
        if (open && o.kind === 'amazon' && !o.custom.some(function (c) { return c.title === COD_TITLE; })) more('＋ Cash on delivery fee', function () { o.custom.push({ title: COD_TITLE, price: COD_FEE }); redraw(); });
        if (open) more('＋ Custom item', function () { o.custom.push({ title: '', price: '' }); var n = redraw().querySelectorAll('.custom input[type=text]'); n[n.length - 1].focus(); });
        if (open && !o.showShip && !String(o.shipping.title).trim()) more('＋ Custom shipping', function () { o.showShip = true; o.shipping = o.kind === 'amazon' ? { title: SHIP_TITLE, price: SHIP_PRICE } : { title: '', price: '' }; redraw().querySelector('.ship input').focus(); });
        more('Take off the list', async function () {     // cancelled on the marketplace, or typed into Shopify by hand
          if (busy || !(await window.pfConfirm(T('Take this order off the list? It will not be created.') + '\n' + o.number, { ok: 'Take off the list', cancel: 'Cancel' }))) return;
          try { await api({ action: 'marketMailHide', number: o.number }); } catch (e) { message(e.message, 'bad'); return; }
          orders.splice(orders.indexOf(o), 1); mail = mail || { orders: [] }; mail.changed = mail.stale = true;
          if (orders.length) review(true); else start();
        });
        if (!open) return box;
        var t2 = el('div', 'sum', '', box); el('span', '', 'Total', t2); sum = data(el('span', '', '', t2), ''); sum.dir = 'ltr'; tot();
        return box;
      }

      /** The marketplace's SKU is not ours: find the product once, it is remembered for the next orders. */
      function chooser(l, parent, row) {
        var b = el('button', 'btn small', l.v ? 'Change the product' : 'Choose the product', parent); b.type = 'button';
        b.addEventListener('click', function () {
          b.hidden = true;
          var p = el('div', 'find', '', row), bar = el('div', 'x2', '', p), text = l.name, res = el('div', '', '', p);
          var i = input(bar, 'text', text, 'Barcode, SKU or product name', function (v) { text = v; }), go = el('button', 'btn', 'Search', bar); go.type = 'button';
          var find = async function () {
            if (!text.trim() || go.disabled) return;
            go.disabled = true; res.innerHTML = ''; el('small', '', 'Searching...', res);
            try {
              var a = await api({ action: 'lookupProduct', code: text }); res.innerHTML = '';
              if (!a.items.length) el('small', 'w', 'No product found. Try part of its name, or its SKU.', res);
              a.items.forEach(function (v) {
                var c = el('button', 'btn hit', '', res); c.type = 'button'; data(el('span', '', '', c), v.title).dir = 'auto'; data(el('small', '', '', c), 'SKU ' + v.sku + ' · ' + v.price).dir = 'ltr';
                c.addEventListener('click', async function () {
                  if (go.disabled) return;
                  go.disabled = true;
                  try {
                    var s = await api({ action: 'setMarketSku', sku: l.sku, variantId: v.variantId });
                    orders.forEach(function (o) { var hit = false; o.lines.forEach(function (x) { if (x.sku === l.sku) { setItem(x, s.item); hit = true; } }); if (hit) settle(o); });
                    var at = d.scrollTop; review(true); d.scrollTop = at;
                  } catch (e) { go.disabled = false; message(e.message, 'bad'); }
                });
              });
            } catch (e) { res.innerHTML = ''; el('small', 'w', e.message, res); }
            go.disabled = false;
          };
          go.addEventListener('click', find);
          i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); find(); } });
          if (text) find(); else i.focus();
        });
      }

      // ----- 3. create -----
      function wrong(o) {      // what stops this order from being sent, '' when nothing
        if (o.lines.some(function (l) { return !(amount(l.qty) >= 1) || amount(l.qty) % 1; })) return 'Check the quantity';
        if (o.lines.some(function (l) { return isNaN(amount(l.price)); })) return 'Check the price';
        if (o.custom.some(function (c) { return !String(c.title).trim() || isNaN(amount(c.price)); })) return 'Write the name and amount of the custom item';
        if (String(o.shipping.title).trim() ? isNaN(amount(o.shipping.price)) : amount(o.shipping.price) > 0) return 'Write the name and amount of the shipping';
        return '';
      }
      async function create() {
        var go = orders.filter(function (o) { return o.on; }), bad = null;
        if (busy || !go.length) return;
        go.forEach(function (o) { o.error = wrong(o); if (o.error && !bad) bad = o; });
        if (bad) { review(true); bad.box.scrollIntoView({ block: 'center' }); return; }
        var sum = go.reduce(function (s, o) { return s + total(o); }, 0).toFixed(2);
        if (!(await window.pfConfirm(T(go.length === 1 ? 'Create 1 order in Shopify?' : 'Create ' + go.length + ' orders in Shopify?') + '\n' + T('Total: ' + sum), { ok: 'Create', cancel: 'Cancel' }))) return;
        busy = true; form.classList.add('busy');
        [].forEach.call(form.querySelectorAll('input,button'), function (x) { x.disabled = true; });
        var failed = 0, stop = '', n = 0;
        for (var i = 0; i < go.length && !stop; i++) {
          var o = go[i];
          message(T('Creating order ' + (i + 1) + ' of ' + go.length + '...'), 'info');
          try {
            var r = await api({ action: 'marketCreate', number: o.number,
              lines: o.lines.map(function (l) { return { variantId: l.v.variantId, sku: l.sku, title: l.v.title, qty: Number(l.qty), price: Number(l.price) }; }),
              custom: o.custom.map(function (c) { return { title: c.title, price: Number(c.price) }; }),
              shipping: String(o.shipping.title).trim() ? { title: o.shipping.title, price: Number(o.shipping.price) } : null });
            o.exists = r.order; o.made = !r.existed; o.on = false; made++; if (!r.existed) n++; if (mail) mail.stale = true;
          } catch (e) {
            failed++; o.error = e.message;
            if (e instanceof TypeError || e instanceof SyntaxError || /reach the server/i.test(e.message)) { stop = 'The connection was lost. Tap Create again: no order is made twice.'; o.error = ''; }
            else if (/did not allow|permission|pass/i.test(e.message)) stop = e.message;   // the next ones would fail the same way
          }
        }
        busy = false; form.classList.remove('busy'); review();
        message([n ? T(n === 1 ? '1 order created in Shopify.' : n + ' orders created in Shopify.') : '', stop ? T(stop) : failed ? T('Not created: ' + failed + '. The reason is on each order.') : ''].filter(Boolean).join('\n') ||
          T('These orders were already in Shopify.'), failed ? 'bad' : 'good');
        var b = form.querySelector('.o .msg2.bad'); if (failed && !stop && b) b.scrollIntoView({ block: 'center' });
      }
    });
  };
})();
