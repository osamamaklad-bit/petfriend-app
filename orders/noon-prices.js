/* Noon's selling prices (owner, 2026-12-24). Loaded by orders/index.html before market.js, which opens it in its own window.
 *
 * Noon's price file (Seller Lab > Catalog > Exports, "noon_catalog_pricing_priceupdate.csv") is uploaded here:
 * 1. its prices fill the Noon orders, because Noon's e-mails have none (the sale price on the days of the sale);
 * 2. new prices are typed here and downloaded as the same file, only the changed products, with the columns price,
 *    sale_price, sale_start and sale_end filled. NOTHING changes on Noon until a person uploads that file there.
 * pfNoonFile = reading and writing the file; pfNoonPrices(w) = the screen (w: the helpers of the window in market.js).
 */
(function () {
  'use strict';
  var T = function (s) { return window.pfT ? window.pfT(s) : s; };
  var norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var COLS = {
    sku: ['partner sku'], title: ['x noon title', 'x partner title'], price: ['current price'], sale: ['current sale price'],
    from: ['current sale start date', 'current sale start'], to: ['current sale end date', 'current sale end'],
    newPrice: ['price'], newSale: ['sale price'], newFrom: ['sale start', 'sale start date'], newTo: ['sale end', 'sale end date']
  };
  function columns(heads) {
    var h = heads.map(norm), c = {};
    Object.keys(COLS).forEach(function (k) { c[k] = -1; COLS[k].some(function (a) { return (c[k] = h.indexOf(a)) !== -1; }); });
    return c;
  }
  var num = function (s) { s = String(s == null ? '' : s).replace(/,/g, '').trim(); return /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Math.round(Number(s) * 100) / 100 : null; };
  var day = function (s) { var m = /^(\d{4}-\d\d-\d\d)/.exec(String(s || '').trim()); return m ? m[1] : ''; };
  var is = function (rows) { var c = columns((rows && rows[0]) || []); return c.sku >= 0 && c.price >= 0 && c.newPrice >= 0; };
  /** Rows of the file → { heads, items: [{sku, title, price, sale, from, to, cells}] }. */
  function read(rows) {
    if (!is(rows)) throw new Error('This is not Noon\'s price file. Download it from Noon Seller Lab: Catalog, then Exports.');
    var heads = rows[0], c = columns(heads);
    var items = rows.slice(1).filter(function (r) { return r[c.sku] && num(r[c.price]) !== null; }).map(function (r) {
      var it = { sku: r[c.sku], title: r[c.title] || '', price: num(r[c.price]), sale: num(r[c.sale]), from: day(r[c.from]), to: day(r[c.to]), cells: heads.map(function (h, i) { return r[i] || ''; }) };
      if (it.sale === null || !it.from || !it.to) { it.sale = null; it.from = it.to = ''; }
      return it;
    });
    if (!items.length) throw new Error('No products with a price were found in this file.');
    return { heads: heads, items: items };
  }
  /** The file for Noon: the same columns, only the changed products. changes: { sku: {price, sale, from, to} }. */
  function write(heads, items, changes) {
    var c = columns(heads), q = function (v) { v = String(v == null ? '' : v); return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var out = [heads];
    items.forEach(function (it) {
      var n = changes[it.sku]; if (!n) return;
      var r = it.cells.slice(), put = function (i, v) { if (i >= 0) r[i] = v; };
      put(c.newPrice, n.price); put(c.newSale, n.sale === null ? '' : n.sale);
      put(c.newFrom, n.sale === null ? '' : n.from + ' 00:00:00'); put(c.newTo, n.sale === null ? '' : n.to + ' 23:59:59');   // as Noon writes them
      out.push(r);
    });
    return out.map(function (r) { return r.map(q).join(','); }).join('\n') + '\n';
  }
  /** The list as it is once Noon has taken the changes. */
  function apply(heads, items, changes) {
    var c = columns(heads);
    return items.map(function (it) {
      var n = changes[it.sku]; if (!n) return it;
      var r = it.cells.slice(), put = function (i, v) { if (i >= 0) r[i] = String(v); };
      put(c.price, n.price); put(c.sale, n.sale === null ? '' : n.sale); put(c.from, n.sale === null ? '' : n.from + ' 00:00:00'); put(c.to, n.sale === null ? '' : n.to + ' 23:59:59');
      return { sku: it.sku, title: it.title, price: n.price, sale: n.sale, from: n.from, to: n.to, cells: r };
    });
  }
  window.pfNoonFile = { is: is, read: read, write: write, apply: apply };

  var DRAFT = 'pf_noon_prices';      // prices typed and not on Noon yet: { at: the list they belong to, items: {sku: {...}} }
  window.pfNoonPrices = function (w) {
    var el = w.el, data = w.data, list = null, changes = {}, words = '', openSku = '', sent = false;
    var today = w.today();
    var keep = function () { try { localStorage.setItem(DRAFT, JSON.stringify({ at: list.at, items: changes })); } catch (e) {} };
    /** What Noon has now, with a sale that is over left out. */
    var now = function (it) { return it.sale !== null && it.to >= today ? { price: it.price, sale: it.sale, from: it.from, to: it.to } : { price: it.price, sale: null, from: '', to: '' }; };
    var same = function (a, b) { return a.price === b.price && a.sale === b.sale && a.from === b.from && a.to === b.to; };
    var count = function () { return Object.keys(changes).length; };

    async function load() {
      w.head('Noon prices'); el('span', 'hint', 'Loading...', w.form);
      try { take(await w.api({ action: 'noonPrices' })); draw(); } catch (e) { list = { at: '', heads: [], items: [] }; draw(e.message, 'bad'); }
    }
    function take(r) {
      list = { at: r.at || '', heads: r.heads || [], items: r.items || [] }; changes = {};
      try { var d = JSON.parse(localStorage.getItem(DRAFT) || 'null'); if (d && d.at === list.at) list.items.forEach(function (it) { if (d.items[it.sku]) changes[it.sku] = d.items[it.sku]; }); } catch (e) {}
    }
    async function save(heads, items, text) {
      w.head('Noon prices'); w.message('Saving...', 'info');
      try {
        var r = await w.api({ action: 'setNoonPrices', base: list ? list.at : '', heads: heads, items: items });
        try { localStorage.removeItem(DRAFT); } catch (e) {}
        list = { at: r.at, heads: heads, items: items }; changes = {}; sent = false; draw(text, 'good');
      } catch (e) { draw(e.message, 'bad'); }
    }
    async function upload(rows) {
      var f; try { f = read(rows); } catch (e) { return draw(e.message, 'bad'); }
      if (count() && !(await window.pfConfirm(T('The new prices you typed and did not finish will be deleted. Continue?'), { ok: 'Upload the file', cancel: 'Cancel' }))) return;
      save(f.heads, f.items, f.items.length === 1 ? '1 product saved with its Noon price.' : f.items.length + ' products saved with their Noon prices.');
    }

    function draw(text, kind) {
      w.head('Noon prices');
      if (text) w.message(text, kind);
      el('span', 'hint', 'Used for the Noon orders, because Noon\'s e-mails show no price.', w.form);
      if (list.at) { var info = el('div', 'msg2 info', '', w.form); info.style.marginTop = '8px'; info.textContent = T('Products: ' + list.items.length) + '\n' + T('Prices saved on: ' + w.day(list.at)); }
      var f = el('input', '', '', w.form); f.type = 'file'; f.hidden = true; f.id = 'noonFile'; f.accept = '.csv,.txt,.tsv,.xlsx,text/csv,text/plain';
      var up = el('button', 'btn' + (list.at ? '' : ' big'), list.at ? '📄 Upload a newer price file' : '📄 Upload Noon\'s price file', w.form); up.type = 'button';
      up.addEventListener('click', function () { f.click(); });
      f.addEventListener('change', async function () { if (!f.files[0]) return; try { upload(await w.fileRows(f.files[0])); } catch (e) { draw(e.message, 'bad'); } });
      el('span', 'hint', 'From Noon Seller Lab: Catalog, then Exports, the price update file.', w.form);
      if (list.items.length) edit();
      var bar = el('div', 'b', '', w.form), b = el('button', 'c', 'Back', bar); b.type = 'button'; b.addEventListener('click', w.back);
      if (list.items.length) { var go = el('button', 'ok', '', bar); go.type = 'button'; go.id = 'noonGo'; go.addEventListener('click', download); counted(); }
    }
    function counted() {
      var b = w.form.querySelector('#noonGo'), n = count();
      if (b) { b.textContent = '⬇ Download the file for Noon (' + n + ')'; b.disabled = !n; }
    }
    function edit() {
      el('h3', '', 'Change the prices on Noon', w.form);
      el('div', 'msg2 warn', 'The price changes on Noon only after you upload the downloaded file in Noon Seller Lab.', w.form);
      if (sent) {
        var s = el('div', 'msg2 info', T('In Noon Seller Lab: Catalog, Imports, Add Imports, then Price and Price Update, and upload the file.') + '\n' + T('Tap the button below once Noon has accepted it.'), w.form);
        var y = el('button', 'btn', 'Noon accepted it: use the new prices', w.form); y.type = 'button'; y.id = 'noonDone'; y.style.margin = '0 0 12px';
        y.addEventListener('click', function () { var bad = problem(); if (bad) return show(bad); save(list.heads, apply(list.heads, list.items, changes), 'The new prices are used in the app now.'); });
      }
      var search = w.input(w.form, 'text', words, 'Product name or SKU', function (v) { words = v; rows(); }); search.type = 'search'; search.id = 'noonFind'; search.placeholder = T('Product name or SKU'); search.style.cssText = 'width:100%;margin:0 0 10px';
      el('div', '', '', w.form).id = 'noonList'; rows();
    }
    function rows() {
      var box = w.form.querySelector('#noonList'); box.innerHTML = '';
      var hit = list.items.filter(function (it) { return !words.trim() || window.pfFind(words, [it.title, it.sku]); });
      hit.forEach(function (it) { box.appendChild(card(it)); });
      if (!hit.length) el('div', 'msg2 info', 'No product found. Try part of its name, or its SKU.', box);
    }
    var limits = function (it) {      // the lowest and highest price Noon has for this product, when the file says
      var h = list.heads.map(norm), v = function (n) { return num(it.cells[h.indexOf(n)]); };
      return { min: Math.max(v('x noon price min') || 0, v('x seller price min') || 0), max: Math.min(v('x noon price max') || Infinity, v('x seller price max') || Infinity) };
    };
    function wrong(it, n) {      // what Noon would refuse, '' when nothing
      if (!(n.price > 0)) return 'Enter the price';
      if (n.sale === null) return now(it).sale !== null ? 'To stop the sale, set its last day to today. Do not empty the sale price.' : n.from || n.to ? 'Enter the sale price, or empty its dates' : '';
      if (!(n.sale > 0) || n.sale >= n.price) return 'The sale price must be below the price';
      if (!n.from || !n.to) return 'Choose the first and last day of the sale';
      if (n.to < n.from) return 'The last day of the sale is before its first day';
      if (n.to < today) return 'The sale has already ended: change its last day';
      return '';
    }
    function careful(it, n) {
      var out = [], l = limits(it), was = now(it), far = function (a, b) { return a && b && Math.abs(a - b) / b > 0.3; };
      if ([n.price, n.sale].some(function (p) { return p !== null && (p < l.min || p > l.max); })) out.push(l.max === Infinity ? 'Noon\'s lowest price for this product: ' + l.min : 'Noon\'s price limits for this product: ' + l.min + ' - ' + l.max);
      if (far(n.price, was.price) || far(n.sale === null ? n.price : n.sale, was.sale === null ? was.price : was.sale)) out.push('A change of more than 30%: Noon may refuse it or ask you to confirm.');
      return out;
    }
    function problem() { return list.items.filter(function (it) { return changes[it.sku] && wrong(it, changes[it.sku]); })[0]; }
    function show(it) { words = ''; openSku = it.sku; draw('Check the prices marked in red.', 'bad'); var c = [].filter.call(w.form.querySelectorAll('#noonList .o'), function (x) { return x.dataset.sku === it.sku; })[0]; if (c) c.scrollIntoView({ block: 'center' }); }

    function card(it) {
      var n = changes[it.sku], was = now(it), box = el('div', 'o' + (n ? ' on' : '')); box.dataset.sku = it.sku;
      var redraw = function () { var c = card(it); box.replaceWith(c); return c; };
      data(el('div', 'n', '', box), it.title || it.sku).dir = 'auto';
      data(el('small', '', '', box), 'SKU ' + it.sku).dir = 'ltr';
      var line = function (text, p, cls) {
        var d = el('div', cls || '', '', box); el('span', '', text, d); data(el('b', '', '', d), '\u00a0' + p.price + (p.sale === null ? '' : ' → ' + p.sale)).dir = 'ltr';
        if (p.sale !== null) data(el('small', '', '', d), '\u00a0' + p.from + ' … ' + p.to).dir = 'ltr';
      };
      line('On Noon now:', was);
      if (n && openSku !== it.sku) line('New:', n);
      var msg = el('div', '', '', box);
      var tell = function () {
        msg.innerHTML = ''; var c = changes[it.sku]; if (!c) return;
        var e = wrong(it, c); if (e) el('div', 'msg2 bad', e, msg).style.margin = '6px 0';
        else careful(it, c).forEach(function (t) { el('div', 'msg2 warn', t, msg).style.margin = '6px 0'; });
      };
      if (openSku === it.sku) {
        var v = Object.assign({}, n || was), set = function () {
          if (same(v, was)) delete changes[it.sku]; else changes[it.sku] = Object.assign({}, v);
          keep(); box.classList.toggle('on', !!changes[it.sku]); tell(); counted();
        };
        var amount = function (s) { return s === '' ? null : Math.round(Number(s) * 100) / 100; }, g = el('div', 'grid', '', box);
        var field = function (name, type, k) { var l = el('label', '', name, g); w.input(l, type, v[k], name, function (x) { v[k] = type === 'number' ? amount(x) : x; set(); }).dir = 'ltr'; };
        field('Price', 'number', 'price'); field('Sale price', 'number', 'sale'); field('First day of the sale', 'date', 'from'); field('Last day of the sale', 'date', 'to');
      }
      box.appendChild(msg); tell();
      var add = el('div', 'add', '', box), b = el('button', 'btn', openSku === it.sku ? 'Done' : 'Change the price', add); b.type = 'button';
      b.addEventListener('click', function () {
        var before = openSku; openSku = before === it.sku ? '' : it.sku;
        if (before && before !== it.sku) { var o = list.items.filter(function (x) { return x.sku === before; })[0], c = [].filter.call(w.form.querySelectorAll('#noonList .o'), function (x) { return x.dataset.sku === before; })[0]; if (o && c) c.replaceWith(card(o)); }
        var me = redraw(), i = me.querySelector('input'); if (i) i.focus();
      });
      if (n) { var u = el('button', 'btn', 'Undo', add); u.type = 'button'; u.addEventListener('click', function () { delete changes[it.sku]; keep(); counted(); redraw(); }); }
      return box;
    }
    function download() {
      var bad = problem(); if (bad) return show(bad);
      if (!count()) return;
      var url = URL.createObjectURL(new Blob([write(list.heads, list.items, changes)], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
      a.href = url; a.download = 'noon_price_update_' + today + '.csv'; w.form.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      sent = true; openSku = ''; draw('The file for Noon is downloaded. Upload it in Noon Seller Lab.', 'good');
    }
    if (w.rows) { list = { at: w.at || '', heads: [], items: [] }; w.api({ action: 'noonPrices' }).then(function (r) { take(r); upload(w.rows); }, function (e) { draw(e.message, 'bad'); }); w.head('Noon prices'); el('span', 'hint', 'Loading...', w.form); }
    else load();
  };
})();
