/* Everything about one order in one window (owner, 2026-12-28): the search on the home screen. Read-only.
 * Server: reqOrderCard (Shopify order, shipments, photos, customer service requests), Tasks pass, Customer service
 * permission. The home screen itself still asks the server nothing until someone searches. */
(function () {
  'use strict';
  const T = (s) => (window.pfT ? window.pfT(s) : s), S = window.pfShip;
  const pass = () => { try { return localStorage.getItem('pf_tpin') || ''; } catch (e) { return ''; } };
  const loc = () => (window.pfLang && window.pfLang.get() === 'ar' ? 'ar-EG-u-nu-latn' : []);
  const day = (iso) => iso ? new Date(iso).toLocaleDateString(loc(), { weekday: 'short', day: 'numeric', month: 'short' }) : '';
  // the words of the Customer service page
  const KIND = { cancel: 'Cancel order', edit: 'Change order', ret: 'Return request', exchange: 'Exchange request', inspect: 'Inspection', complaint: 'Complaint', note: 'Note' };
  const STATUS = { open: 'Not handled yet', done: 'Carried out', rejected: 'Rejected', pending: 'Waiting for an answer', allowed: 'Inspection allowed', denied: 'Inspection not allowed',
    working: 'Following up', resolved: 'Resolved', free: 'Approved: free', paid: 'Approved: customer pays', answered: 'Answered', closed: 'Closed' };
  const FUL = { UNFULFILLED: 'Not fulfilled', PARTIALLY_FULFILLED: 'Partly fulfilled', FULFILLED: 'Fulfilled', IN_PROGRESS: 'In progress', ON_HOLD: 'On hold' };
  const PAID = { PAID: 'Paid', PENDING: 'Not paid yet', PARTIALLY_PAID: 'Partly paid', REFUNDED: 'Refunded', PARTIALLY_REFUNDED: 'Partly refunded', VOIDED: 'Payment cancelled', AUTHORIZED: 'Not paid yet' };
  const css = '.ocard{width:min(560px,calc(100vw - 16px));max-height:calc(100dvh - 16px)}.ocard h3{font-size:15px;margin:16px 0 6px}.ocard p{margin:4px 0}' +
    '.ocard .bx{border:2px solid var(--line);border-radius:12px;padding:9px 12px;margin:0 0 8px;font-size:14px;overflow-wrap:anywhere}.ocard .bx.bad{border-color:var(--bad)}' +
    '.ocard .ln{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}.ocard .mu{color:var(--muted)}.ocard .why{color:var(--bad);font-weight:700;margin-top:4px}' +
    '.ocard .tg{border-radius:99px;padding:2px 10px;font-size:13px;font-weight:700;background:var(--paper);color:var(--muted)}.ocard .tg.k{background:var(--ink);color:var(--paper)}' +
    '.ocard .tg.ok{border:0;background:var(--ok-bg);color:var(--ok)}.ocard .tg.bad{background:var(--bad-bg);color:var(--bad)}.ocard .tg.warn{color:var(--warn)}' +
    '.ocard .bt{display:inline-flex;align-items:center;min-height:40px;border:2px solid var(--line);border-radius:9px;background:var(--card);color:var(--ink);padding:4px 12px;font:inherit;font-size:14px;font-weight:700;text-decoration:none;cursor:pointer}' +
    '.ocard .bt.wa{background:#15803d;border-color:#15803d;color:#fff}.ocard .im{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.ocard .im img{display:block;width:96px;height:96px;object-fit:cover;border-radius:8px}' +
    '.ocard .go2{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.ocard .err{color:var(--bad);font-weight:600}';

  function el(tag, cls, text, parent, data) {
    const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text;
    if (data) { e.setAttribute('data-no-i18n', ''); e.dir = 'auto'; }
    if (parent) parent.appendChild(e); return e;
  }
  function btn(text, parent, fn, cls) { const b = el('button', cls || 'bt', text, parent); b.type = 'button'; b.addEventListener('click', fn); return b; }
  async function api(p, body) {
    const r = await fetch(window.PF_API_URL, { method: 'POST', body: JSON.stringify(Object.assign({ tpin: p }, body)) }), j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Request failed'); return j;
  }
  const post = (msg) => { try { window.parent.postMessage(msg, location.origin); } catch (e) {} };

  window.pfOrderCard = async function (num) {
    if (!pass()) {
      const v = await window.pfSettings({ title: 'Settings', fields: [{ key: 'tpin', pass: 'pf_tpin', hint: 'The same pass as the Tasks tab: the manager\'s, or your own.' }] });
      if (!v || !v.tpin) return;
      try { localStorage.setItem('pf_tpin', v.tpin); } catch (e) {}
    }
    const p = pass();
    window.pfSettingsStyle();
    if (!document.getElementById('ocard-css')) { const s = el('style', '', css, document.head); s.id = 'ocard-css'; }
    const d = el('dialog', 'pfset ocard', null, document.body), f = el('form', '', null, d);
    f.addEventListener('submit', (e) => e.preventDefault());
    d.addEventListener('close', () => d.remove());
    d.showModal(); load();

    async function load() {
      f.innerHTML = ''; el('h2', '', num, f, true); el('p', 'mu', 'Searching...', f);
      let r;
      try { r = await api(p, { action: 'reqOrderCard', order: num }); }
      catch (e) {
        if (!d.open) return;
        f.innerHTML = ''; el('h2', '', num, f, true); const m = el('p', 'err', e.message, f); m.setAttribute('role', 'alert');
        const b = el('div', 'b', null, f); btn('Close', b, () => d.close(), 'c'); btn('Try again', b, load, 'ok'); return;
      }
      if (d.open) draw(r);
    }
    function leave(msg) { d.close(); post(msg); }
    function draw(r) {
      const o = r.order; f.innerHTML = '';
      const h = el('h2', '', null, f), name = [o.name, o.customer].filter(Boolean); h.setAttribute('data-no-i18n', '');
      const ht = el('span', '', null, h); name.forEach((s, i) => { if (i) ht.append(' — '); el('bdi', '', s, ht); });
      const top = el('div', 'ln', null, f);
      if (o.cancelled) el('span', 'tg bad', 'Order cancelled', top);
      else if (o.fulfillment) el('span', 'tg ' + (o.fulfillment === 'FULFILLED' ? 'ok' : 'warn'), FUL[o.fulfillment] || o.fulfillment, top);
      if (o.paid) el('span', 'tg ' + (o.paid === 'PAID' ? 'ok' : ''), PAID[o.paid] || o.paid, top);
      if (o.total) el('b', '', o.total, top, true);
      if (o.city) el('span', '', o.city, top, true);
      if (o.createdAt) el('span', 'mu', day(o.createdAt), top, true);
      if (o.unchecked) el('p', 'err', 'Shopify did not answer: only what the app itself has saved is shown.', f);
      else if (r.partial) el('p', 'err', 'The shipment numbers on the Shopify order could not be read.', f);
      const tel = String(o.phone || '').replace(/[^\d+]/g, '');
      if (tel) {
        const c = el('div', 'go2', null, f), a = el('a', 'bt', '📞 ' + tel, c, true), wa = S.waNumber(tel); a.dir = 'ltr'; a.href = 'tel:' + tel;
        if (wa) { const w = el('a', 'bt wa', 'WhatsApp', c); w.href = 'https://wa.me/' + wa; w.target = '_blank'; w.rel = 'noopener'; }
      }
      el('h3', '', 'Shipment tracking', f);
      if (!r.shipments.length) el('p', 'mu', 'No shipment is recorded for this order.', f);
      r.shipments.forEach(function (x) {
        const s = S.status(x), b = el('div', 'bx' + (x.group === 'bad' ? ' bad' : ''), null, f), l = el('div', 'ln', null, b);
        el('span', 'tg ' + s.tone, s.text, l, s.raw); el('span', 'tg k', x.carrier, l); el('b', '', x.tn, l, true);
        if (!S.FINAL[x.group] && (x.whyCode || x.why)) { const w = el('div', 'why', null, b); el('span', '', 'Last failed attempt:', w); w.append(' '); el('span', '', S.WHY[x.whyCode] || x.why || String(x.whyCode), w, !S.WHY[x.whyCode]); }
      });
      el('h3', '', 'Shipment photos', f);
      if (!r.photos.length) el('p', 'mu', 'No photos are saved for this order.', f);
      r.photos.forEach(function (g) {
        const b = el('div', 'bx', null, f), l = el('div', 'ln', null, b), ret = /return$/i.test(g.carrier), im = el('div', 'im', null, b);
        el('span', 'tg k', g.carrier.replace(/\s*(rejected\s+)?return$/i, '') || 'Bosta', l);
        if (ret) el('span', 'tg', /rejected/i.test(g.carrier) ? 'Rejected return' : 'Received return', l);
        el('b', '', g.tn, l, true); el('span', 'mu', day(g.at), l, true);
        const go = btn('📷 Show the photos (' + g.count + ')', l, async function () {
          go.disabled = true;
          try {
            const q = await api(p, { action: 'reqOrderPhotos', tn: g.tn, carrier: g.carrier }), ok = q.photos.filter((x) => /^data:image\//.test(x.thumb || ''));
            ok.forEach(function (x) { const a = el(/^https:/.test(x.url) ? 'a' : 'span', '', null, im); if (a.href !== undefined) { a.href = x.url; a.target = '_blank'; a.rel = 'noopener'; } const i = el('img', '', null, a); i.src = x.thumb; i.alt = ''; });
            if (ok.length) go.remove(); else { go.disabled = false; window.pfToast(T('The photos could not be opened.'), 'bad'); }
          } catch (e) { go.disabled = false; window.pfToast(T(e.message), 'bad'); }
        });
      });
      el('h3', '', 'Requests and complaints', f);
      if (!r.requests.length) el('p', 'mu', 'No requests or complaints for this order.', f);
      r.requests.forEach(function (x) {
        const b = el('div', 'bx', null, f), l = el('div', 'ln', null, b);
        el('span', 'tg k', KIND[x.kind] || x.kind, l); el('span', 'tg', STATUS[x.status] || x.status, l); el('span', 'mu', day(x.createdAt), l, true);
        if (x.details) el('p', '', x.details, b, true);
        if (x.note) { const n = el('p', 'mu', null, b); el('span', '', 'Note:', n); n.append(' '); el('span', '', x.note, n, true); }
      });
      const g = el('div', 'go2', null, f);
      if (!o.cancelled && !o.unchecked && window.pfCan('fulfill')) btn('Open in Orders', g, () => leave({ type: 'pf-open-order', order: o.name }));
      if (r.shipments.length) btn('Shipment tracking', g, () => leave({ type: 'pf-go', tab: 'tracking', view: 'find:' + o.name }));
      if (r.requests.length) btn('Customer service', g, () => leave({ type: 'pf-go', tab: 'customers', view: 'find:' + o.name }));
      d.scrollTop = 0;
    }
  };
})();
