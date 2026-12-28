/* PFOP: the paper copy of a return / exchange request (owner, 2026-12-28): one A5 page, always in Arabic.
 *   pfSlip.makePdf(item) -> Promise(base64 PDF); item = an entry of reqInit / reqSave (kind `ret` or `exchange`).
 * The browser draws the page (it joins Arabic letters and orders mixed text correctly) at 300 dpi and jsPDF wraps it. The server
 * (`reqPrint`) puts the file in the Drive folder "Invoices", which the store's computer prints with SumatraPDF. */
(function () {
  'use strict';
  var W = 148, H = 210, M = 9, PX = 300 / 25.4;   // A5 in mm, margins, pixels per mm
  var KIND = { ret: 'طلب إرجاع', exchange: 'طلب استبدال' };
  var STATUS = { pending: 'في انتظار الموافقة', free: 'موافَق عليه: مجانًا', paid: 'موافَق عليه: على حساب العميل', rejected: 'مرفوض', done: 'تم التنفيذ' };
  var FUL = { UNFULFILLED: 'لم يُجهَّز', PARTIALLY_FULFILLED: 'مُجهَّز جزئيًا', FULFILLED: 'تم تجهيزه', IN_PROGRESS: 'قيد التجهيز', ON_HOLD: 'معلّق' };
  var STRONG = /[A-Za-z\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/;
  function rtl(t) { var m = STRONG.exec(t); return !!m && !/[A-Za-z]/.test(m[0]); }
  function iso(t) { return '\u2068' + t + '\u2069'; }   // keeps its own direction inside a line
  function when(d) {
    return new Date(d).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function setFont(g, mm) { g.font = '700 ' + (mm * PX).toFixed(1) + 'px PFCairo, "Noto Sans Arabic", Tahoma, sans-serif'; }
  /** The text in lines no wider than w (mm): at spaces, or inside a word that is too long by itself. */
  function wrap(g, text, w) {
    var out = [], max = w * PX, fits = function (t) { return g.measureText(t).width <= max; };
    String(text).split(/\r?\n/).forEach(function (par) {
      var line = '', dir = rtl(par);
      par.trim().split(/\s+/).forEach(function (word) {
        if (line && fits(line + ' ' + word)) { line += ' ' + word; return; }
        if (line) { out.push({ t: line, rtl: dir }); line = ''; }
        while (!fits(word)) {
          var n = word.length - 1; while (n > 1 && !fits(word.slice(0, n))) n--;
          out.push({ t: word.slice(0, n), rtl: dir }); word = word.slice(n);
        }
        line = word;
      });
      if (line) out.push({ t: line, rtl: dir });
    });
    return out;
  }

  /** Draws the page with text of `size` mm; returns where it ends (mm), so a long text is drawn again smaller. */
  function draw(c, x, size) {
    var g = c.getContext('2d'), y = M, info = x.info || {}, right = W - M, inner = W - 2 * M;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000'; g.strokeStyle = '#000'; g.textBaseline = 'alphabetic';
    function text(t, mm, tx, ty, align, dir) { setFont(g, mm); g.textAlign = align; g.direction = dir || 'rtl'; g.fillText(t, tx * PX, ty * PX); }
    function rule(ty, mm) { g.fillRect(M * PX, ty * PX, inner * PX, Math.max(1, mm * PX)); }
    // heading: what it is, the order, when it was written
    text(KIND[x.kind], 9, right, y + 8, 'right'); text('PetFriend', 6, M, y + 7, 'left', 'ltr');
    y += 13; rule(y, 0.6); y += 9;
    text('الطلب', 5, right, y, 'right'); text(String(x.order || ''), 8.5, M, y + 0.5, 'left', 'ltr');
    y += 4.5; rule(y, 0.25);
    // the facts, one per line; what is not known is left out
    [['التاريخ', when(x.createdAt)], ['الحالة', STATUS[x.status] || x.status], ['العميل', x.customer || info.customer],
      ['الهاتف', x.phone || info.phone, 'ltr'], ['المدينة', info.city], ['إجمالي الطلب', info.total, 'ltr'],
      ['تجهيز الطلب', FUL[info.fulfillment] || info.fulfillment], ['كتبه', x.createdBy], ['الصور', x.photos ? x.photos + ' (في التطبيق)' : '']
    ].forEach(function (f) {
      if (!f[1]) return;
      setFont(g, size); var lines = wrap(g, f[1], inner - 34);
      y += 1.2;
      lines.forEach(function (l, i) {
        y += size * 1.55;
        if (!i) text(f[0], size, right, y, 'right');
        text(l.t, size, right - 34, y, 'right', f[2] || (l.rtl ? 'rtl' : 'ltr'));
      });
      y += 1.6; rule(y, 0.12);
    });
    // what the customer wants, then the note written with the answer
    [[x.kind === 'exchange' ? 'تفاصيل الاستبدال' : 'سبب الإرجاع والتفاصيل', x.details], ['ملاحظة', x.note]].forEach(function (b) {
      if (!b[1]) return;
      y += 8; text(b[0] + ':', size, right, y, 'right'); y += 2.5;
      var top = y; setFont(g, size); y += 1.5;
      wrap(g, b[1], inner - 8).forEach(function (l) { y += size * 1.6; text(l.t, size, l.rtl ? right - 4 : M + 4, y, l.rtl ? 'right' : 'left', l.rtl ? 'rtl' : 'ltr'); });
      y += 3.5; g.lineWidth = 0.35 * PX; g.strokeRect(M * PX, top * PX, inner * PX, (y - top) * PX);
    });
    return y;
  }

  function makePdf(x) {
    return Promise.all([window.pfLabels.loadJsPdf(), window.pfLabels.loadArabicFont()]).then(function (got) {
      var c = document.createElement('canvas'); c.width = Math.round(W * PX); c.height = Math.round(H * PX);
      var size = 4.6; while (draw(c, x, size) > H - M && size > 2) size -= 0.2;   // always one page
      var doc = new got[0]({ orientation: 'portrait', unit: 'mm', format: [W, H], compress: true });
      doc.addImage(c.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, W, H);
      return doc.output('datauristring').split(',')[1];
    });
  }
  window.pfSlip = { makePdf: makePdf };
})();
