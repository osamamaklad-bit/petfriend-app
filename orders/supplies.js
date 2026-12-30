/* Receive supplies (owner, 2026-12-28; Purchase orders tab, "🧰 Receive supplies"): packing materials, not products for sale.
 * The list of materials, the units and everything saved are on the server (Code.gs, "Supplies"); nothing goes to Shopify.
 * pfSupplies(api) opens the window; api = the page's own request function. */
(function () {
  'use strict';
  var T = function (s) { return window.pfT ? window.pfT(s) : s; };
  var ar = function () { return !!window.pfLang && window.pfLang.get() === 'ar'; };
  var UNITS = [['piece', 'Piece'], ['roll', 'Roll'], ['pack', 'Pack'], ['carton', 'Carton'], ['kg', 'Kilogram'], ['metre', 'Metre']];
  var GROUPS = [['bosta', 'Bosta'], ['amazon', 'Amazon'], ['noon', 'Noon'], ['', 'Other materials']];   // each opens and closes (owner's sizes, 2026-12-30)
  var unitName = function (u) { var x = UNITS.filter(function (y) { return y[0] === u; })[0]; return x ? T(x[1]) : u; };
  var css = '.sup{width:min(560px,calc(100vw - 16px));max-height:calc(100dvh - 16px)}' +
    '.sup input,.sup select{box-sizing:border-box;min-height:44px;font:inherit;font-size:16px;padding:8px 10px;border:2px solid var(--line);border-radius:10px;background:var(--card);color:var(--ink)}' +
    '.sup label input{width:100%;margin-top:5px}.sup h3{font-size:16px;margin:18px 0 6px}' +
    '.sup .top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:14px 0 8px}.sup .top h3{margin:0}.sup .top .btn{min-height:40px;font-size:14px;padding:4px 12px}' +
    '.sup .m{display:grid;grid-template-columns:minmax(0,1fr) 84px 104px;gap:6px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}' +
    '.sup .m .n{font-weight:700;overflow-wrap:anywhere}.sup .m small{display:block;font-weight:400;font-size:12px;color:var(--muted)}.sup .m input,.sup .m select{width:100%;min-width:0}' +
    '.sup .m.ed{grid-template-columns:minmax(0,1fr) 84px 104px 40px}.sup .m.on{background:var(--done-bg)}.sup .m.on input{border-color:var(--ok)}' +
    '.sup .g{border:2px solid var(--line);border-radius:12px;padding:0 10px;margin:0 0 8px}.sup summary{display:flex;align-items:center;gap:8px;min-height:48px;font-weight:700;font-size:17px;cursor:pointer;list-style:none}.sup summary::-webkit-details-marker{display:none}' +
    '.sup summary span{flex:1}.sup summary b{color:var(--ok)}.sup summary::after{content:"\\25BE"}.sup .g[open] summary::after{content:"\\25B4"}' +
    '.sup .x{min-height:44px;border:0;background:transparent;color:var(--muted);font-size:16px;cursor:pointer;padding:0}' +
    '.sup .btn{font:inherit;font-weight:700;min-height:44px;padding:8px 14px;border-radius:10px;border:2px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}' +
    '.sup .new{display:grid;grid-template-columns:minmax(0,1fr) 110px;gap:6px;border-top:1px solid var(--line);padding-top:10px}.sup .new .btn{grid-column:1/-1}' +
    '.sup .msg2{border-radius:10px;padding:10px 12px;margin:0 0 12px;font-weight:600;background:var(--bad-bg);color:var(--bad)}.sup .msg2.good{background:var(--ok-bg);color:var(--ok)}' +
    '.sup .rc{border:2px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 8px}.sup .rc .h{display:flex;justify-content:space-between;gap:8px;align-items:center;font-weight:700}' +
    '.sup .rc .h .btn{min-height:40px;font-size:13px;padding:4px 12px}.sup .rc small{display:block;color:var(--muted);overflow-wrap:anywhere}.sup .rc ul{margin:4px 0 0;padding-inline-start:18px}.sup .rc li{overflow-wrap:anywhere}' +
    '@media (max-width:420px){.sup .m{grid-template-columns:minmax(0,1fr) 72px 96px;gap:5px}.sup .m.ed{grid-template-columns:minmax(0,1fr) 72px 92px 32px}.sup .m input,.sup .m select{padding:8px 5px}}' +
    '@media (max-width:374px){.sup .m{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.sup .m.ed{grid-template-columns:minmax(0,1fr) minmax(0,1fr) 40px}.sup .m>div{grid-column:1/-1}}' +
    '.sup input[type=number]{appearance:textfield;-moz-appearance:textfield}.sup input::-webkit-inner-spin-button{appearance:none;margin:0}';
  function el(tag, cls, text, parent) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; if (parent) parent.appendChild(e); return e; }
  function data(tag, cls, text, parent) { var e = el(tag, cls, text, parent); e.setAttribute('data-no-i18n', ''); e.dir = 'auto'; return e; }
  function button(cls, text, parent, fn) { var b = el('button', cls, text, parent); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function day(iso) { return new Date(iso).toLocaleString(ar() ? 'ar-EG-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  function unitBox(parent, value, fn) {
    var s = el('select', '', '', parent); s.setAttribute('aria-label', 'Unit');
    UNITS.forEach(function (u) { var o = el('option', '', u[1], s); o.value = u[0]; }); s.value = value;
    s.addEventListener('change', function () { fn(s.value); }); return s;
  }
  function newId() { return 'sup-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10); }

  window.pfSupplies = function (api) {
    if (window.pfSettingsStyle) window.pfSettingsStyle();
    if (!document.getElementById('sup-css')) { var st = el('style'); st.id = 'sup-css'; st.textContent = css; document.head.appendChild(st); }
    var d = el('dialog', 'pfset sup'), form = el('form', '', '', d), st0 = null, busy = false, editing = false, closing = false, rid = newId();
    var open = {};                                                         // which groups are open
    var typed = { qty: {}, unit: {}, supplier: '', note: '', name: '', newUnit: 'piece' };        // kept when the window is drawn again
    var itemName = function (it) { return !ar() && it.en ? it.en : it.name; };
    var lineName = function (l) { var it = st0.items.filter(function (x) { return x.id === l.itemId; })[0]; return it ? itemName(it) : !ar() && l.en ? l.en : l.name; };
    var dirty = function () { return !!(typed.supplier.trim() || typed.note.trim() || typed.name.trim() || Object.keys(typed.qty).some(function (k) { return typed.qty[k] !== ''; })); };

    function message(text, good) {
      var m = form.querySelector('.msg2') || form.insertBefore(el('div'), form.children[1]);
      m.className = 'msg2' + (good ? ' good' : ''); m.setAttribute('role', good ? 'status' : 'alert'); m.textContent = text; m.scrollIntoView({ block: 'nearest' });
    }
    async function send(body, done) {
      if (busy) return; busy = true;
      form.querySelectorAll('button,input,select').forEach(function (b) { b.disabled = true; });
      try { st0 = await api(body); busy = false; if (done) done(); }
      catch (e) { busy = false; if (st0) draw(); else failed(); message(e.message); }
    }
    async function close() {
      if (busy || closing) return; closing = true;
      if (!dirty() || await window.pfConfirm('Close without saving what was typed?', { ok: 'Close', cancel: 'Go back', danger: true })) d.close();
      closing = false;
    }
    function failed() {
      form.innerHTML = ''; el('h2', '', 'Receive supplies', form);
      var bar = el('div', 'b', '', form); button('c', 'Close', bar, close); button('ok', 'Try again', bar, load);
    }
    function load() { form.innerHTML = ''; el('h2', '', 'Receive supplies', form); el('p', 'hint', 'Loading...', form); send({ action: 'supplyList' }, draw); }

    function draw() {
      form.innerHTML = ''; el('h2', '', 'Receive supplies', form);
      el('span', 'hint', 'Packing materials only. They are not added to the stock in Shopify.', form).style.margin = '-8px 0 12px';
      var text = function (label, key, max) {
        var l = el('label', '', label, form), i = el('input', '', '', l); i.type = 'text'; i.dir = 'auto'; i.maxLength = max; i.value = typed[key]; i.id = 'sup-' + key;
        i.addEventListener('input', function () { typed[key] = i.value; });
      };
      text('Supplier (optional)', 'supplier', 80);
      // taking a material off the list only after "Edit the list", away from the quantities (owner, 2026-12-28)
      var top = el('div', 'top', '', form); el('h3', '', 'What was received', top);
      if (st0.items.length) button('btn', editing ? '✓ Finish editing' : '✎ Edit the list', top, function () { editing = !editing; draw(); }).id = 'sup-edit';
      GROUPS.forEach(function (gr) {
       var list = st0.items.filter(function (it) { return (it.group || '') === gr[0]; }); if (!list.length) return;
       var box = el('details', 'g', '', form), sm = el('summary', '', '', box), cnt; el('span', '', gr[1], sm); cnt = data('b', '', '', sm);
       box.dataset.g = gr[0]; box.open = !!open[gr[0]]; box.addEventListener('toggle', function () { open[gr[0]] = box.open; });
       var count = function () { var k = list.filter(function (it) { return Number(typed.qty[it.id]) > 0; }).length; cnt.textContent = k ? '✓ ' + k : ''; }; count();
       list.forEach(function (it) {
        var row = el('div', editing ? 'm ed' : 'm', '', box), n = el('div', '', '', row), q = el('input', '', '', row), name = itemName(it);
        row.dataset.id = it.id;
        data('div', 'n', name, n);
        if (it.last) { var s = el('small', '', '', n); el('span', '', 'Last received:', s); data('span', '', ' ' + it.last.qty + ' ' + unitName(it.last.unit) + ' · ' + day(it.last.at), s); }
        q.type = 'number'; q.min = 0; q.step = 'any'; q.inputMode = 'decimal'; q.dir = 'ltr'; q.placeholder = '0'; q.setAttribute('aria-label', T('Quantity') + ': ' + name);
        q.value = typed.qty[it.id] || '';
        var mark = function () { row.classList.toggle('on', Number(q.value) > 0); }; mark();
        q.addEventListener('input', function () { typed.qty[it.id] = q.validity.badInput ? 'x' : q.value; mark(); count(); });
        unitBox(row, typed.unit[it.id] || (it.last && it.last.unit) || it.unit, function (v) { typed.unit[it.id] = v; });
        if (editing) button('x', '✕', row, async function () {
          if (!await window.pfConfirm(T('Take this material off the list? What was received before stays saved.') + '\n\u2068' + name + '\u2069', { ok: 'Remove', danger: true })) return;
          send({ action: 'supplyItemRemove', id: it.id }, function () { delete typed.qty[it.id]; draw(); });
        }).setAttribute('aria-label', T('Remove') + ': ' + name);
       });
      });
      var nw = el('div', 'new', '', form), ni = el('input', '', '', nw); ni.type = 'text'; ni.dir = 'auto'; ni.maxLength = 60; ni.id = 'sup-name'; ni.placeholder = 'Another material'; ni.setAttribute('aria-label', 'Name of the new material');
      ni.value = typed.name; ni.addEventListener('input', function () { typed.name = ni.value; });
      unitBox(nw, typed.newUnit, function (v) { typed.newUnit = v; });
      var add = function () { send({ action: 'supplyItemSave', name: ni.value, unit: typed.newUnit }, function () {
        typed.name = ''; open[''] = true; draw(); var all = form.querySelectorAll('.m input'); if (all.length) all[all.length - 1].focus();
      }); };
      button('btn', '＋ Add to the list', nw, add).id = 'sup-add';
      ni.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      el('div', '', '', form).style.height = '14px';
      text('Note (optional)', 'note', 300);

      el('h3', '', 'Previous receives', form);
      if (!st0.receipts.length) el('span', 'hint', 'Nothing received yet.', form);
      st0.receipts.forEach(function (r) {
        var c = el('div', 'rc', '', form), h = el('div', 'h', '', c); data('span', '', day(r.at), h);
        button('btn', 'Cancel this receive', h, async function () {
          if (await window.pfConfirm('Cancel this receive? Use it only when it was saved by mistake.', { ok: 'Cancel this receive', cancel: 'Go back', danger: true }))
            send({ action: 'supplyCancel', id: r.id }, function () { draw(); message('The receive was cancelled.', true); });
        });
        var who = [r.supplier, r.by === 'Manager' ? T('Manager') : r.by].filter(Boolean).join(' · '); if (who) data('small', '', who, c);
        var ul = el('ul', '', '', c); r.lines.forEach(function (l) { data('li', '', lineName(l) + ': ' + l.qty + ' ' + unitName(l.unit), ul); });
        if (r.note) data('small', '', r.note, c);
      });
      var bar = el('div', 'b', '', form); button('c', 'Close', bar, close); var ok = el('button', 'ok', 'Save the receive', bar); ok.type = 'submit'; ok.id = 'sup-save';
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault(); if (!st0 || busy) return;
      var bad = false, lines = st0.items.filter(function (it) { return (typed.qty[it.id] || '') !== ''; }).map(function (it) {
        var q = Number(typed.qty[it.id]); if (!(q > 0)) bad = true;
        return { itemId: it.id, qty: q, unit: typed.unit[it.id] || (it.last && it.last.unit) || it.unit };
      });
      if (bad) return message('The quantity must be a number above 0');
      if (!lines.length) return message('Type the quantity of at least one material');
      if (typed.name.trim()) return message('Add the new material to the list first, or empty its box.');
      // the same id until it is saved: sent again after a lost answer, the server saves it once
      send({ action: 'supplyReceive', requestId: rid, supplier: typed.supplier, note: typed.note, lines: lines }, function () {
        rid = newId(); typed.qty = {}; typed.supplier = typed.note = ''; draw(); message('The receive was saved.', true);
      });
    });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    d.addEventListener('close', function () { d.remove(); });
    document.body.appendChild(d); d.showModal(); load();
  };
})();
