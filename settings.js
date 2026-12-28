/* Pet Friend: the Settings window, shared by the POS, Orders and Shipments tabs.
 *
 *   pfSettings({ title: 'Settings', fields: [
 *     { key: 'pin', label: 'PIN', secret: true, numeric: true, value: '1234' }
 *   ]}).then(values => { ... })   // values = { pin: '...' }, or null if cancelled
 *
 * Also pfConfirm(message, { ok, cancel, title, danger }) -> Promise<boolean> and pfAlert(message): branded
 * replacements for the browser's confirm() / alert().
 *
 * In the window titled 'Settings' a page gives only its own pass, { key, pass: 'appKey' } (a name of PASSES); the passes
 * of the other sections are added and saved here (owner, 2026-12-23). Other loaded pages hear of a change: pfOnPass (access.js). When the person's
 * own pass opens the sections (access.js), only that pass is asked for.
 *
 * Secret fields show as dots with a Show/Hide button. Text is in English and is
 * translated by i18n.js like the rest of the page.
 */
(function () {
  'use strict';
  var BASE = (document.currentScript && document.currentScript.src) || location.href; // to find the logo
  var css =
    '.pfset{border:0;border-radius:14px;padding:0;width:min(420px,calc(100vw - 32px));color:#2a1417;background:#fff;box-shadow:0 12px 40px #0004}' +
    '.pfset::backdrop{background:#0006}' +
    '.pfset form{padding:18px;margin:0;font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.pfset h2{margin:0 0 14px;font-size:19px;display:flex;align-items:center;gap:10px}' +
    '.pfset h2 img{width:32px;height:32px;border-radius:9px}' +
    '.pfset label{display:block;font-size:14px;font-weight:600;color:#6b5f62;margin:0 0 12px}' +
    '.pfset .in{display:flex;gap:6px;margin-top:5px}' +
    '.pfset input{flex:1;min-width:0;font:inherit;font-size:18px;padding:11px 12px;border:2px solid #b9ecf1;border-radius:10px;background:#fff;color:inherit}' +
    '.pfset input:focus{outline:none;border-color:#e3031b}' +
    '.pfset .eye{font:inherit;font-size:13px;padding:0 12px;border:2px solid #b9ecf1;border-radius:10px;background:#fff;color:inherit;cursor:pointer}' +
    '.pfset .b{display:flex;gap:8px;justify-content:flex-end;margin:12px -18px -18px;padding:10px 18px 14px;position:sticky;bottom:0;background:inherit}' +
    '.pfset form,.pfset{background:#fff}' +
    '.pfset .b button{font:inherit;font-weight:600;padding:11px 18px;border-radius:10px;cursor:pointer}' +
    '.pfset .c{background:#fff;color:inherit;border:2px solid #b9ecf1}' +
    '.pfset .ok{background:#e3031b;color:#fff;border:2px solid #e3031b}' +
    '.pfset .lang{display:flex;gap:6px;margin-top:5px}' +
    '.pfset .hint{display:block;font-weight:400;font-size:12px;color:#6b5f62;margin-top:4px}' +
    '.pfset .fld{font-size:14px;font-weight:600;color:#6b5f62;margin:0 0 12px}' +
    '.pfset .me{margin:-6px 0 14px;font-size:14px;color:#6b5f62}.pfset .me b{color:#2a1417}.pfset button:disabled{opacity:.55;cursor:default}' +
    '.pflangbtn{font-weight:700!important}' +
    '.pfset .ver{margin:14px 0 0;font-size:12px;color:#6b5f62;text-align:center}' +
    '.pfempty{text-align:center;padding:28px 14px;margin:8px 0;border:2px dashed #b9ecf1;border-radius:14px;color:#6b5f62;grid-column:1/-1}' +
    '.pfempty .ic{font-size:34px;line-height:1;margin-bottom:8px}' +
    '.pfempty .tx{font-size:16px;font-weight:600;line-height:1.5;white-space:pre-line}' +
    '.pfempty button{margin-top:14px;font:inherit;font-size:16px;font-weight:700;padding:11px 20px;border-radius:12px;border:2px solid #e3031b;background:#e3031b;color:#fff;cursor:pointer}' +
    '.pfempty.err{border-color:#f3b3ba;color:#b00016}' +
    '.pfempty.err button{background:#fff;color:#b00016;border-color:#f3b3ba}' +
    '.pfconf .msg{margin:0 0 4px;font-size:17px;line-height:1.45;white-space:pre-line;color:inherit}' +
    '.pfconf h2{color:#e3031b}.pfconf .b button{min-width:110px}' +
    '.pfconf.danger .ok{background:#c2410c;border-color:#c2410c}' +
    '.pfset .lang button{flex:1;font:inherit;font-size:16px;font-weight:600;padding:10px;border:2px solid #b9ecf1;border-radius:10px;background:#fff;color:inherit;cursor:pointer}' +
    '.pfset .lang button.on{background:#e3031b;border-color:#e3031b;color:#fff}' +
    '@media (prefers-color-scheme:dark){.pfconf h2{color:#ff4a5c}' +
    '.pfset,.pfset form{background:#17282b;color:#eaf7f8}.pfset label,.pfset .fld{color:#8fb0b3}' +
    '.pfset input,.pfset .eye,.pfset .c{background:#0f1c1e;border-color:#27403f}' +
    '.pfset input:focus{border-color:#ff4a5c}.pfset .ok{background:#ff4a5c;border-color:#ff4a5c;color:#1a0508}' +
    '.pfset .ver{color:#8fb0b3}.pfempty{border-color:#27403f;color:#8fb0b3}.pfempty button{background:#ff4a5c;border-color:#ff4a5c;color:#1a0508}' +
    '.pfempty.err{border-color:#7a2630;color:#ff8a96}.pfempty.err button{background:transparent;color:#ff8a96;border-color:#7a2630}' +
    '.pfset .hint,.pfset .me{color:#8fb0b3}.pfset .me b{color:#eaf7f8}.pfset .lang button{background:#0f1c1e;border-color:#27403f}.pfset .lang button.on{background:#ff4a5c;border-color:#ff4a5c;color:#1a0508}}';

  function addStyle() {
    if (document.getElementById('pfset-css')) return;
    var s = document.createElement('style');
    s.id = 'pfset-css';
    s.textContent = css;
    document.head.appendChild(s);
  }

  /* ✕ at the top of EVERY window (owner, 2026-12-28): added here when any <dialog> opens, so new windows get it by
   * themselves. It stays in sight while the window scrolls (top left in Arabic) and does what Esc / Android Back does:
   * the window's own 'cancel' listener decides (asks about unsaved changes, or waits while busy), otherwise it closes. */
  function addCloseX(d) {
    if (d.querySelector(':scope > .pfx')) return;
    if (!document.getElementById('pfx-css')) {
      var s = document.createElement('style'); s.id = 'pfx-css';
      s.textContent = '.pfx{position:sticky;top:6px;height:0;z-index:5;display:flex;justify-content:flex-end;padding:0 6px;background:inherit}' +
        '.pfx button{flex:none;width:40px;height:40px;margin:0;padding:0;border:2px solid #b9ecf1;border-radius:50%;background:inherit;color:inherit;font:700 18px/1 system-ui,sans-serif;cursor:pointer}' +
        '.pfx button:focus-visible{outline:3px solid #e3031b;outline-offset:1px}.pfx~form>:first-child{padding-inline-end:40px}' +
        '@media (prefers-color-scheme:dark){.pfx button{border-color:#27403f}}';
      document.head.appendChild(s);
    }
    var w = document.createElement('div'), b = document.createElement('button');
    w.className = 'pfx'; b.type = 'button'; b.textContent = '✕'; b.setAttribute('aria-label', 'Close');
    b.addEventListener('click', function () { if (d.dispatchEvent(new Event('cancel', { cancelable: true })) && d.open) d.close(); });
    w.appendChild(b); d.insertBefore(w, d.firstChild);
  }
  if (window.HTMLDialogElement && HTMLDialogElement.prototype.showModal) {
    var showModal = HTMLDialogElement.prototype.showModal;
    // after opening, so the first box of the window gets the focus as before, not the ✕
    HTMLDialogElement.prototype.showModal = function () { showModal.call(this); addCloseX(this); };
  }

  // The passes of every section, in one Settings window (owner, 2026-12-23), by their name in localStorage
  var PASSES = {
    pin: { label: 'POS pass', numeric: true },
    appKey: { label: 'Orders pass', hint: 'The same pass opens Orders, Check, Purchase orders, Pick list and Today.' },
    pfs_pin: { label: 'Shipments pass', hint: 'The same pass opens Shipments and Return shipments.', numeric: true },
    pf_tpin: { label: 'Tasks pass', hint: 'The manager\'s pass, or your own pass from the manager. It also opens the sections the manager allowed you.' }
  };
  function savedPass(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  window.pfSettingsStyle = addStyle;   // the windows of access.js look the same

  function pfSettings(opts) {
    addStyle();
    var fields = (opts.fields || []).map(function (f) {
      return f.pass ? Object.assign({ secret: true, value: savedPass(f.pass) }, PASSES[f.pass], f) : f;
    });
    if (opts.title === 'Settings') Object.keys(PASSES).forEach(function (k) {   // the other sections' passes, after the page's own
      if (!fields.some(function (f) { return f.pass === k; })) fields.push(Object.assign({ key: 'other:' + k, other: k, secret: true, value: savedPass(k) }, PASSES[k]));
    });
    // signed in with an own pass that opens the sections: the shared passes are not used, so not asked for (kept as saved)
    var own1 = opts.title === 'Settings' && window.pfOwnPass(), kept = {};
    if (own1) fields = fields.filter(function (f) {
      if (!f.pass && !f.other || (f.pass || f.other) === 'pf_tpin') return true;
      if (f.pass) kept[f.key] = savedPass(f.pass);
      return false;
    });
    return new Promise(function (resolve) {
      var d = document.createElement('dialog');
      d.className = 'pfset';
      var form = document.createElement('form');
      var h = document.createElement('h2');
      var logo = document.createElement('img');
      logo.src = new URL('pfop-icon-192.png', BASE).href;
      logo.alt = '';
      h.appendChild(logo);
      h.appendChild(document.createTextNode(opts.title || 'Settings'));
      form.appendChild(h);

      var person = opts.title === 'Settings' ? window.pfMe() : null;
      if (person) {
        var wp = document.createElement('p');
        wp.className = 'me';
        wp.appendChild(document.createElement('span')).textContent = 'Signed in:';
        wp.appendChild(document.createTextNode(' '));
        var wn = wp.appendChild(document.createElement('b'));
        wn.textContent = person.role === 'manager' ? 'The manager' : person.name;
        if (person.role !== 'manager') wn.setAttribute('data-no-i18n', '');
        form.appendChild(wp);
      }

      var inputs = {};
      fields.forEach(function (f) {
        var lab = document.createElement('label');
        lab.appendChild(document.createTextNode(f.label));
        var row = document.createElement('div');
        row.className = 'in';
        var inp = document.createElement('input');
        inp.type = f.secret ? 'password' : (f.type || 'text'); // e.g. 'date' shows a date picker
        inp.value = f.value || '';
        inp.autocomplete = 'off';
        inp.spellcheck = false;
        inp.setAttribute('autocapitalize', 'off');
        if (f.numeric) inp.inputMode = 'numeric';
        inp.dir = 'ltr';
        row.appendChild(inp);
        if (f.secret) {
          var eye = document.createElement('button');
          eye.type = 'button';
          eye.className = 'eye';
          eye.textContent = 'Show';
          eye.addEventListener('click', function () {
            var show = inp.type === 'password';
            inp.type = show ? 'text' : 'password';
            eye.textContent = show ? 'Hide' : 'Show';
            inp.focus();
          });
          row.appendChild(eye);
        }
        lab.appendChild(row);
        if (f.hint) {                                   // e.g. which tabs share this pass
          var hint = document.createElement('small');
          hint.className = 'hint';
          hint.textContent = f.hint;
          lab.appendChild(hint);
        }
        form.appendChild(lab);
        inputs[f.key] = inp;
      });

      // Who may open what (owner, 2026-12-23): not shown to an employee known by their own pass
      if (opts.title === 'Settings' && (!person || person.role === 'manager')) {
        var pf = document.createElement('div');
        pf.className = 'fld';
        var pr = document.createElement('div');
        pr.className = 'lang';
        var pb = document.createElement('button');
        pb.type = 'button'; pb.id = 'pfPermBtn'; pb.textContent = 'Employee permissions';
        pb.disabled = !person;
        pb.addEventListener('click', function () { d.close(); window.pfPermissions(); });
        pr.appendChild(pb);
        var mb = document.createElement('button');
        mb.type = 'button'; mb.id = 'pfMailBtn'; mb.textContent = 'Order e-mail reader';
        mb.disabled = !person;
        mb.addEventListener('click', function () { d.close(); window.pfMailReader(); });
        pr.appendChild(mb); pf.appendChild(pr);
        var ph = document.createElement('small');
        ph.className = 'hint';
        ph.textContent = person ? 'Employee permissions: choose what each employee may open. Order e-mail reader: connect it with its key.' : 'For the manager: save the manager\'s pass above in "Tasks pass" first.';
        pf.appendChild(ph);
        form.appendChild(pf);
      }

      // The Settings window of every tab also holds the language (English / Arabic). It applies at once,
      // and the other tabs follow (they share the saved choice). Not shown in other windows (e.g. Edit expiry).
      if (window.pfLang && (opts.language || opts.title === 'Settings')) {
        var ll = document.createElement('label');
        ll.appendChild(document.createTextNode('Language'));
        var lr = document.createElement('div');
        lr.className = 'lang';
        [['en', 'English'], ['ar', 'العربية']].forEach(function (x) {
          var b = document.createElement('button');
          b.type = 'button';
          b.textContent = x[1];
          b.setAttribute('data-no-i18n', '');
          b.dataset.lang = x[0];
          if (window.pfLang.get() === x[0]) b.className = 'on';
          b.addEventListener('click', function () {
            window.pfLang.set(x[0]);
            lr.querySelectorAll('button').forEach(function (y) { y.className = y.dataset.lang === x[0] ? 'on' : ''; });
          });
          lr.appendChild(b);
        });
        ll.appendChild(lr);
        form.appendChild(ll);
      }

      // the scanner camera opens by itself, or only with its button (owner, 2026-12-22). Applies at once, on this
      // device, for every tab (pfAutoCam reads it each time).
      if (opts.title === 'Settings') {
        var cf = document.createElement('div');
        cf.className = 'fld';
        cf.appendChild(document.createTextNode('Open the barcode camera automatically'));
        var cr = document.createElement('div');
        cr.className = 'lang';
        var paintCam = function () {
          cr.querySelectorAll('button').forEach(function (y) {
            var on = y.dataset.cam === camAuto();
            y.className = on ? 'on' : ''; y.setAttribute('aria-pressed', String(on));
          });
        };
        [['on', 'On'], ['off', 'Off']].forEach(function (x) {
          var b = document.createElement('button');
          b.type = 'button'; b.textContent = x[1]; b.dataset.cam = x[0];
          b.addEventListener('click', function () { try { localStorage.setItem('pf_cam_auto', x[0]); } catch (e) {} paintCam(); });
          cr.appendChild(b);
        });
        paintCam();
        cf.appendChild(cr);
        var ch = document.createElement('small');
        ch.className = 'hint';
        ch.textContent = 'For phones and tablets, in every scanning page. When off, the camera opens only with its button.';
        cf.appendChild(ch);
        form.appendChild(cf);
      }

      // the version, out of the page headers (owner, 2026-11-28): shown only here
      if (opts.title === 'Settings' && window.PF_APP_VERSION) {
        var ver = document.createElement('p');
        ver.className = 'ver';
        var vl = document.createElement('span');
        vl.textContent = 'Version:';
        var vn = document.createElement('bdi');    // numbers stay in order in Arabic too
        vn.setAttribute('data-no-i18n', ''); vn.dir = 'ltr';
        vn.textContent = 'app ' + window.PF_APP_VERSION + (window.PF_SERVER_SEEN ? ' · server ' + window.PF_SERVER_SEEN : '');
        ver.appendChild(vl); ver.appendChild(document.createTextNode(' ')); ver.appendChild(vn);
        form.appendChild(ver);
      }

      var bar = document.createElement('div');
      bar.className = 'b';
      var cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'c';
      cancel.textContent = 'Cancel';
      var ok = document.createElement('button');
      ok.type = 'submit';
      ok.className = 'ok';
      ok.textContent = 'Save';
      bar.appendChild(cancel);
      bar.appendChild(ok);
      form.appendChild(bar);
      d.appendChild(form);

      var result = null;
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        if (ok.disabled) return;
        var out = Object.assign({}, kept), tpin = savedPass('pf_tpin');
        fields.forEach(function (f) {
          var v = inputs[f.key].value.trim(), k = f.other || f.pass;
          if (!f.other) out[f.key] = v;
          if (k && v !== savedPass(k)) { try { localStorage.setItem(k, v); } catch (x) {} }
        });
        result = out;
        if (savedPass('pf_tpin') === tpin) { window.pfPassSaved(); d.close(); return; }
        // another person: ask the server who it is and what they may open, before the page loads (not longer than 8 s)
        ok.disabled = true; ok.textContent = 'Checking...';
        Promise.race([window.pfMeRefresh(true, true), new Promise(function (done) { setTimeout(done, 8000); })])
          .then(function () { window.pfPassSaved(); d.close(); });
      });
      cancel.addEventListener('click', function () { d.close(); });
      d.addEventListener('close', function () { d.remove(); resolve(result); }); // Esc also lands here (cancel)

      document.body.appendChild(d);
      d.showModal();
      var own = fields.filter(function (f) { return !f.other; }).map(function (f) { return inputs[f.key]; });
      (own.filter(function (i) { return !i.value; })[0] || own[0] || ok).focus();
    });
  }

  /* Branded yes / no window instead of the browser's confirm() (which shows the site address and can't be styled).
   *   if (await pfConfirm('Receive 4 items?', { ok: 'Receive', title: 'Receive' })) { ... }
   * Resolves true for the OK button, false for Cancel / Esc / a tap outside. The text is translated by i18n.js
   * (pass it already translated with pfT when it is built from pieces). */
  function pfConfirm(message, o) {
    o = o || {};
    addStyle();
    return new Promise(function (resolve) {
      var d = document.createElement('dialog');
      d.className = 'pfset pfconf' + (o.danger ? ' danger' : '');
      var form = document.createElement('form');
      var h = document.createElement('h2');
      var logo = document.createElement('img');
      logo.src = new URL('pfop-icon-192.png', BASE).href;
      logo.alt = '';
      h.appendChild(logo);
      h.appendChild(document.createTextNode(o.title || 'PFOP'));
      form.appendChild(h);
      var m = document.createElement('p');
      m.className = 'msg';
      m.textContent = message;
      form.appendChild(m);
      var bar = document.createElement('div');
      bar.className = 'b';
      var no = document.createElement('button');
      no.type = 'button'; no.className = 'c'; no.textContent = o.cancel || 'Cancel';
      var yes = document.createElement('button');
      yes.type = 'submit'; yes.className = 'ok'; yes.textContent = o.ok || 'OK';
      if (o.alert) no.hidden = true;                      // pfAlert: one button
      bar.appendChild(no); bar.appendChild(yes);
      form.appendChild(bar);
      d.appendChild(form);
      var answer = false;
      form.addEventListener('submit', function (e) { e.preventDefault(); answer = true; d.close(); });
      no.addEventListener('click', function () { d.close(); });
      d.addEventListener('click', function (e) { if (e.target === d) d.close(); });   // tap on the dark backdrop
      d.addEventListener('close', function () { d.remove(); resolve(answer); });
      document.body.appendChild(d);
      d.showModal();
      yes.focus();
    });
  }
  function pfAlert(message, o) { return pfConfirm(message, Object.assign({ alert: true, ok: 'OK' }, o || {})).then(function () {}); }

  /* Language button in every tab's header, next to the Settings button (English <-> العربية). It names the language
   * you switch TO, and all tabs follow (they share the saved choice). */
  function addLangButton() {
    if (!window.pfLang || document.querySelector('.pflangbtn')) return;
    var set = document.querySelector('#settingsBtn, #setBtn, button[onclick="settings()"]');
    if (!set) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = (set.className ? set.className + ' ' : '') + 'pflangbtn';
    b.setAttribute('data-no-i18n', '');
    b.setAttribute('aria-label', 'Language');
    var st = set.getAttribute('style') || '';
    if (/margin-left:\s*auto/.test(st)) {           // Shipments: the gap moves to the first of the two buttons
      b.setAttribute('style', st);
      set.setAttribute('style', st.replace(/margin-left:\s*auto;?/, 'margin-left:6px;'));
    } else if (st) b.setAttribute('style', st);
    function label() { b.textContent = window.pfLang.get() === 'ar' ? 'English' : 'العربية'; }
    label();
    b.addEventListener('click', function () { window.pfLang.set(window.pfLang.get() === 'ar' ? 'en' : 'ar'); });
    document.addEventListener('pf-lang', label);
    set.parentNode.insertBefore(b, set);
  }
  // Inside the app: the logo in a tab's header goes to the home screen (Today)
  function homeLogo() {
    if (window.parent === window) return;
    var logo = document.querySelector('header .logo, h1 .logo, .hd .logo');
    if (!logo || logo.dataset.home) return;
    logo.dataset.home = '1';
    logo.style.cursor = 'pointer';
    logo.setAttribute('role', 'button');
    logo.setAttribute('aria-label', 'Home');
    logo.addEventListener('click', function () { try { window.parent.postMessage('pf-home', location.origin); } catch (e) {} });
  }
  function onReady() { addLangButton(); homeLogo(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady); else onReady();

  /* A clear message in place of an empty list, with an optional button:
   *   pfEmpty(box, { icon: '👍', text: 'No open orders right now.', button: 'Refresh', onClick: load, kind: 'err' })
   * Replaces what is in the box. The text is translated by i18n.js. */
  function pfEmpty(box, o) {
    addStyle();
    o = o || {};
    box.innerHTML = '';
    var c = document.createElement('div');
    c.className = 'pfempty' + (o.kind ? ' ' + o.kind : '');
    if (o.icon) { var i = document.createElement('div'); i.className = 'ic'; i.setAttribute('aria-hidden', 'true'); i.textContent = o.icon; c.appendChild(i); }
    var t = document.createElement('div'); t.className = 'tx'; t.textContent = o.text || ''; c.appendChild(t);
    if (o.button && o.onClick) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = o.button;
      b.addEventListener('click', o.onClick); c.appendChild(b);
    }
    box.appendChild(c);
    return c;
  }

  /* The barcode camera library (vendor/html5-qrcode, ~375 KB) is loaded only when the camera is first opened
   * (owner, 2026-11-30: faster pages). await pfScanner() before new Html5Qrcode(...). */
  var scannerP = null;
  function pfScanner() {
    if (window.Html5Qrcode) return Promise.resolve(window.Html5Qrcode);
    if (!scannerP) scannerP = new Promise(function (ok, bad) {
      var s = document.createElement('script');
      s.src = new URL('vendor/html5-qrcode.min.js', BASE).href;
      s.onload = function () { window.Html5Qrcode ? ok(window.Html5Qrcode) : bad(new Error('The camera scanner did not load. Try again.')); };
      s.onerror = function () { scannerP = null; bad(new Error('The camera scanner did not load. Check the internet and try again.')); };
      document.head.appendChild(s);
    });
    return scannerP;
  }
  window.pfScanner = pfScanner;

  /* Lists shown at once from the last copy saved on this phone, then refreshed from the server (owner, 2026-11-30).
   * Saved per pass (a short fingerprint, never the pass), so another employee's pass never shows someone else's list.
   *   const c = pfCache.get('orders', pass); if (c) show(c.data);   ...   pfCache.set('orders', pass, fresh)
   * Only lists are saved this way; actions (fulfill, receive, save...) always wait for the server. */
  function fp(s) { var h = 5381; s = String(s || ''); for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }
  window.pfCache = {
    get: function (name, pass) {
      try { var v = localStorage.getItem('pfc_' + name + '_' + fp(pass)); return v ? JSON.parse(v) : null; } catch (e) { return null; }
    },
    set: function (name, pass, data) {
      try {
        var v = JSON.stringify({ at: Date.now(), data: data });
        if (v.length < 1500000) localStorage.setItem('pfc_' + name + '_' + fp(pass), v);
      } catch (e) { /* full or blocked: the list just loads from the server */ }
    }
  };

  /* ---------- barcode scanner gun (USB / Bluetooth) without clicking the box first (owner, 2026-12-02) ----------
   * A scanner types the code very fast and presses Enter. When no text box has the focus (after a click on a button,
   * on the page, or on the main page's tab bar: the main page forwards it as {type: 'pf-scan'}), those keys are caught
   * here and handed to the page: pfOnScan(function (code) { ... }). Typing in a text box works as before (the boxes
   * read the scanner themselves), and nothing is caught while a window is open. Keys must come less than 80 ms apart,
   * so a person typing on the page is never taken for a scan. */
  var scanFn = null;
  window.pfOnScan = function (fn) { scanFn = fn; };
  window.pfWedge = function (onCode) {   // also used by the main page
    var buf = '', last = 0;
    document.addEventListener('keydown', function (e) {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      var t = e.target;
      if ((t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) || document.querySelector('dialog[open]')) { buf = ''; return; }
      var now = Date.now();
      if (now - last > 80) buf = '';   // a pause: a new code starts
      last = now;
      if (e.key === 'Enter') {
        if (buf.length >= 3) { e.preventDefault(); e.stopPropagation(); var c = buf; buf = ''; onCode(c); }
        buf = ''; return;
      }
      if (e.key && e.key.length === 1) { buf += e.key; if (buf.length > 1) e.preventDefault(); }   // e.g. a space must not press a button
    }, true);
  };
  window.pfWedge(function (c) { if (scanFn) scanFn(c); });
  window.addEventListener('message', function (e) {
    if (e.origin === location.origin && e.data && e.data.type === 'pf-scan' && scanFn && !document.querySelector('dialog[open]')) scanFn(String(e.data.code || ''));
  });
  /* ---------- results always come into view (owner, 2026-12-02) ----------
   * pfReveal(el, kind): scrolls the result (a product found, the item just scanned, a saved shipment...) into view and
   *   flashes it (kind 'ok' green, 'warn' amber, 'bad' red).
   * pfToast(text, kind): a short message floating at the top of the screen (✓ / ! / ✗), for when the page's own
   *   message is out of view; tap to close. pfInView(el): is the element on screen? */
  (function () {
    var st = document.createElement('style');
    st.textContent =
      '@keyframes pfFlashOk{0%,100%{box-shadow:0 0 0 0 transparent}25%{box-shadow:0 0 0 4px #16a34a,0 0 18px 2px #16a34a88}}' +
      '@keyframes pfFlashWarn{0%,100%{box-shadow:0 0 0 0 transparent}25%{box-shadow:0 0 0 4px #d97706,0 0 18px 2px #d9770688}}' +
      '@keyframes pfFlashBad{0%,100%{box-shadow:0 0 0 0 transparent}25%{box-shadow:0 0 0 4px #dc2626,0 0 18px 2px #dc262688}}' +
      '.pf-flash-ok{animation:pfFlashOk 1.3s ease-out}.pf-flash-warn{animation:pfFlashWarn 1.3s ease-out}.pf-flash-bad{animation:pfFlashBad 1.3s ease-out}' +
      '#pfToast{position:fixed;left:50%;top:max(10px,env(safe-area-inset-top));transform:translate(-50%,-140%);z-index:2147483000;max-width:min(520px,calc(100vw - 24px));' +
      'padding:12px 18px;border-radius:14px;font:700 16px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#fff;background:#15803d;' +
      'box-shadow:0 10px 30px #0005;transition:transform .25s ease-out,opacity .25s;opacity:0;white-space:pre-line;text-align:center;cursor:pointer}' +
      '#pfToast.on{transform:translate(-50%,0);opacity:1}#pfToast.warn{background:#b45309}#pfToast.bad{background:#b91c1c}' +
      '@media (prefers-reduced-motion:reduce){.pf-flash-ok,.pf-flash-warn,.pf-flash-bad{animation:none;outline:3px solid currentColor}#pfToast{transition:none}}';
    (document.head || document.documentElement).appendChild(st);
  })();
  function reduced() { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } }
  window.pfInView = function (el) {
    if (!el || !el.getClientRects().length) return false;
    var r = el.getBoundingClientRect(), h = window.innerHeight || document.documentElement.clientHeight;
    return r.top >= 0 && r.top < h - 24 && r.bottom > 24;
  };
  window.pfReveal = function (el, kind, block) {
    if (el && el.closest('.pf-folded') && !el.getClientRects().length) window.pfUnfold(el.closest('.pf-folded'));   // in a folded list
    if (!el || !el.getClientRects().length) return;
    var c = 'pf-flash-' + (kind === 'bad' ? 'bad' : kind === 'warn' ? 'warn' : 'ok');
    el.classList.remove('pf-flash-ok', 'pf-flash-warn', 'pf-flash-bad'); void el.offsetWidth; el.classList.add(c);
    setTimeout(function () { el.classList.remove(c); }, 1400);
    // a moment later: the page may still change size (the Arabic translation, a message above), then scroll
    setTimeout(function () {
      if (!el.isConnected || !el.getClientRects().length) return;
      el.style.scrollMargin = '14px';
      try { el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: block || 'center' }); } catch (e) { el.scrollIntoView(); }
    }, 60);
  };
  var toastT = 0;
  window.pfToast = function (text, kind) {
    text = String(text || '').trim(); if (!text) return;
    var t = document.getElementById('pfToast');
    if (!t) {
      t = document.createElement('div'); t.id = 'pfToast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
      t.addEventListener('click', function () { t.classList.remove('on'); });
      document.body.appendChild(t);
    }
    var first = text.split('\n').slice(0, 3).join('\n');
    t.textContent = '';   // the icon apart, so the text is translated like the page's own message (i18n.js)
    var ic = document.createElement('span'); ic.textContent = kind === 'bad' ? '✗ ' : kind === 'warn' ? '! ' : '✓ '; ic.setAttribute('data-no-i18n', '');
    var tx = document.createElement('span'); tx.textContent = first;
    t.appendChild(ic); t.appendChild(tx);
    t.className = (kind === 'bad' || kind === 'warn' ? kind : '') + ' on';
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.classList.remove('on'); }, kind === 'bad' ? 4500 : kind === 'warn' ? 3500 : 2600);
  };

  /** A phone or tablet (touch screen, no mouse): the camera opens by itself on the scanning pages. */
  window.pfMobile = function () { try { return matchMedia('(hover: none) and (pointer: coarse)').matches; } catch (e) { return false; } };

  function camAuto() { try { return localStorage.getItem('pf_cam_auto') === 'off' ? 'off' : 'on'; } catch (e) { return 'on'; } }
  /** May the camera open by itself here? A phone / tablet, and not turned off in Settings (owner, 2026-12-22). */
  window.pfAutoCam = function () { return window.pfMobile() && camAuto() === 'on'; };

  /* ---------- long lists can be folded (owner, 2026-12-22) ----------
   * pfFold(list, name): when the list has more than FOLD_LONG rows, a button above and below it folds it to its first
   *   FOLD_KEEP rows and opens it again. Lists start open. With a name the choice is remembered on this device; without
   *   one (the items of an open order) it is not. Follows the list by itself when the page draws it again.
   * pfUnfold(list): opens it, without changing the remembered choice (a new order; pfReveal of a hidden row). */
  var FOLD_LONG = 8, FOLD_KEEP = 3;
  window.pfFold = function (list, name) {
    if (!document.getElementById('pffold-css')) {
      var st = document.createElement('style');
      st.id = 'pffold-css';
      st.textContent = '@media not print{.pf-folded>:nth-child(n+' + (FOLD_KEEP + 1) + '){display:none!important}}@media print{.pffold{display:none!important}}' +
        '.pffold{display:block;width:100%;margin:0 0 8px;padding:9px 12px;border:2px solid #b9ecf1;border-radius:10px;background:transparent;color:inherit;font:600 14px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;cursor:pointer}' +
        '.pffold.end{margin:8px 0}.pffold[hidden]{display:none!important}.pffold::before{content:"\\25B4";margin-inline-end:8px}.pffold[aria-expanded=false]::before{content:"\\25BE"}' +
        '@media (prefers-color-scheme:dark){.pffold{border-color:#27403f}}';
      document.head.appendChild(st);
    }
    var key = name ? 'pf_fold_' + name : '', folded = false;
    try { folded = !!key && localStorage.getItem(key) === '1'; } catch (e) {}
    function mk(cls) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'pffold' + cls;
      b.addEventListener('click', function () {
        folded = !folded;
        try { if (key) localStorage.setItem(key, folded ? '1' : '0'); } catch (e) {}
        paint();
        if (folded && !window.pfInView(top)) top.scrollIntoView({ block: 'start' });   // folded from its end: back to its start
      });
      return b;
    }
    var top = mk(''), end = mk(' end');
    list.before(top); list.after(end);
    function paint() {
      var n = list.children.length, long = n > FOLD_LONG && !list.hidden, shut = long && folded;
      list.classList.toggle('pf-folded', shut);
      top.hidden = !long; end.hidden = !long || shut;
      [top, end].forEach(function (b) {
        b.textContent = (shut ? 'Show the whole list (' : 'Fold the list (') + n + ')';
        b.setAttribute('aria-expanded', String(!shut));
      });
    }
    list.pfUnfold = function () { if (folded) { folded = false; paint(); } };
    new MutationObserver(paint).observe(list, { childList: true, attributes: true, attributeFilter: ['hidden'] });
    paint();
  };
  /* Searching typed names (owner, 2026-12-23): the same letters written differently match (أ إ آ ا, ة ه, ى ي, Arabic
   * digits, tashkeel, capitals). pfFind(what was typed, [texts]): every word typed is in the texts, in any order. */
  window.pfNorm = function (s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[\u0660-\u0669]/g, function (d) { return d.charCodeAt(0) - 0x660; })
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىئ]/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و')
      .replace(/[\s\-_,.#]+/g, ' ').trim();
  };
  window.pfFind = function (typed, texts) {
    var hay = window.pfNorm(texts.join(' '));
    return window.pfNorm(typed).split(' ').every(function (w) { return hay.indexOf(w) !== -1; });
  };

  /* A few choices as buttons instead of a drop-down list (owner, 2026-12-28): the <select> stays, hidden, and keeps the
   * value and its events, so the page reads it as before. */
  window.pfChoices = function (sel) {
    if (!document.getElementById('pfch-css')) {
      var s = document.createElement('style'); s.id = 'pfch-css';
      s.textContent = '.pfch{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px;margin:4px 0 0}' +
        '.pfch button{min-height:44px;margin:0;padding:6px 8px;border:2px solid var(--line);border-radius:10px;background:var(--card,#fff);color:var(--ink);font:inherit;font-size:15px;font-weight:700;cursor:pointer}' +
        '.pfch button[aria-pressed=true]{background:var(--accent,#d9001b);border-color:var(--accent,#d9001b);color:var(--on,#fff)}';
      document.head.appendChild(s);
    }
    var g = document.createElement('div'); g.className = 'pfch'; g.setAttribute('role', 'group');
    if (sel.getAttribute('aria-label')) g.setAttribute('aria-label', sel.getAttribute('aria-label'));
    function paint() { [].forEach.call(g.children, function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === sel.value)); }); }
    [].forEach.call(sel.options, function (o) {
      var b = document.createElement('button'); b.type = 'button'; b.dataset.v = o.value; b.textContent = o.textContent;
      b.addEventListener('click', function () {
        sel.value = o.value; paint();
        ['input', 'change'].forEach(function (n) { sel.dispatchEvent(new Event(n, { bubbles: true })); });
      });
      g.appendChild(b);
    });
    sel.style.display = 'none'; sel.after(g); paint();
    return g;
  };
  window.pfUnfold = function (list) { if (list && list.pfUnfold) list.pfUnfold(); };

  window.pfSettings = pfSettings;
  window.pfEmpty = pfEmpty;
  window.pfConfirm = pfConfirm;
  window.pfAlert = pfAlert;

  // ---------- pages scroll only up and down: then a sideways swipe is not a browser scroll, so Chrome counts it as a
  // real touch and the main page can save its Back step at once (lists that scroll sideways keep working: a scrolling
  // box uses its own touch-action) ----------
  (function () {
    var st = document.createElement('style');
    st.textContent = 'html{touch-action:pan-y pinch-zoom}';
    (document.head || document.documentElement).appendChild(st);
  })();

  // ---------- every real tap is reported to the main page, so its Back step (back to home) is saved then ----------
  if (window.parent !== window) {
    // a little after the tap, so a button that opens another page (its click comes right after) is handled first
    document.addEventListener('pointerup', function () {
      setTimeout(function () { try { window.parent.postMessage('pf-act', location.origin); } catch (x) {} }, 30);
    }, { capture: true, passive: true });
  }

  // ---------- swipe left / right to move between the app's pages (the main page decides where) ----------
  // Only a quick, mostly sideways swipe counts. Not while a window is open, and not when it starts on something that
  // moves sideways itself (a text box, a list that scrolls sideways, the camera, a slider).
  (function () {
    if (window.parent === window || !('ontouchstart' in window)) return;
    var x0 = 0, y0 = 0, t0 = 0, ok = false;
    function blocked(el) {
      for (var n = el; n && n !== document.body; n = n.parentElement) {
        if (/^(INPUT|TEXTAREA|SELECT|VIDEO|CANVAS)$/.test(n.tagName) || n.isContentEditable || n.id === 'reader') return true;
        if (n.scrollWidth > n.clientWidth + 4 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
      }
      return !!document.querySelector('dialog[open]');
    }
    document.addEventListener('touchstart', function (e) {
      ok = e.touches.length === 1 && !blocked(e.target);
      if (!ok) return;
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (!ok) return; ok = false;
      var t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
      if (Date.now() - t0 > 700 || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.55) return;
      if (window.getSelection && String(window.getSelection()).length) return;   // selecting text, not swiping
      try { window.parent.postMessage({ type: 'pf-swipe', dir: dx < 0 ? 'left' : 'right' }, location.origin); } catch (x) {}
    }, { passive: true });
  })();
})();

/* A screen that refreshes itself (owner, 2026-12-24): not while the app is hidden (phone locked) or left untouched for
 * 5 minutes, and at once when someone comes back. `run` returns false when its screen is not the one shown. */
window.pfAutoRefresh = function (every, run) {
  var IDLE = 5 * 60 * 1000, used = Date.now(), last = Date.now();
  function go() { if (run() !== false) last = Date.now(); }
  function back(idle) { used = Date.now(); if (idle && !document.hidden && Date.now() - last > 30000) go(); }
  setInterval(function () { if (!document.hidden && Date.now() - used < IDLE) go(); }, every);
  ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
    document.addEventListener(ev, function () { back(Date.now() - used >= IDLE); }, { capture: true, passive: true });
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) back(true); });
};
