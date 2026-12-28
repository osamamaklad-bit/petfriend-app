/* PFOP: who is using the app and what they may open (owner, 2026-12-23), shared by the main page and every tab.
 *
 * The person's own pass is the Tasks pass (pf_tpin): the manager's, or the employee's own. The server says who it is
 * (action myAccess) and the answer is kept in pf_me: { fp, role, name, perms }. perms null = everything (the manager),
 * or the manager has not chosen this employee's permissions yet (the shared section passes are used, as before).
 *
 *   pfPass('appKey')   the pass a page sends to the server: the own pass when it opens the sections, else the saved one
 *   pfCan('edit')      may this person do it?          pfCanTab('orders')   may they open this page?
 *   pfOnPass(name, fn) the pass a page uses changed (in another page, or the server's answer): fn(new pass)
 *   pfOnAccess(fn)     the permissions may have changed: hide / show buttons
 *   pfPermissions()    the manager's window: Settings > Employee permissions
 *   pfMailReader()     the manager's window: Settings > Order e-mail reader (its key)
 *
 * Hiding buttons is only for clarity: the SERVER checks every action (needPerm_ in Code.gs).
 */
(function () {
  'use strict';
  var EVERY = 600000;   // ask the server again after 10 minutes
  function get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function set(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {} }
  function fp(s) { var h = 5381; s = String(s || ''); for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }

  /** The person, as the server last said; null when unknown (no own pass, or a pass not checked yet). */
  function me() {
    var pass = get('pf_tpin'); if (!pass) return null;
    try { var m = JSON.parse(get('pf_me') || 'null'); return m && m.fp === fp(pass) ? m : null; } catch (e) { return null; }
  }
  function ownPassOpens() { var m = me(); return !!m && (m.role === 'manager' || Array.isArray(m.perms)); }
  window.pfMe = me;
  window.pfPass = function (name) { return name !== 'pf_tpin' && ownPassOpens() ? get('pf_tpin') : get(name); };
  window.pfOwnPass = ownPassOpens;
  window.pfCan = function (perm) { var m = me(); return !m || !Array.isArray(m.perms) || m.perms.indexOf(perm) !== -1; };
  // the permission each page needs (any one); a page not listed is open to everyone (home, their own tasks)
  var TABS = { pos: ['pos'], check: ['check'], orders: ['fulfill', 'returns'], receive: ['receive'], picklist: ['picklist'],
    shipments: ['shipments'], returns: ['retships'], customers: ['customers'], tracking: ['customers'], dashboard: ['dashboard'] };
  window.pfCanTab = function (t) { return !TABS[t] || TABS[t].some(window.pfCan); };

  // ---------- changes ----------
  var watchers = [], access = [];
  function changed(quiet) {
    access.forEach(function (fn) { fn(); });
    watchers.forEach(function (w) {
      var v = window.pfPass(w.name); if (v === w.last) return;
      w.last = v; if (!quiet) w.fn(v);
    });
  }
  window.pfOnPass = function (name, fn) { watchers.push({ name: name, fn: fn, last: window.pfPass(name) }); };
  window.pfOnAccess = function (fn) { access.push(fn); };
  window.addEventListener('storage', function (e) {
    if (e.key === null || e.key === 'pf_me' || e.key === 'pf_tpin' || watchers.some(function (w) { return w.name === e.key; })) changed();
  });
  /** This page just saved its passes and loads by itself: only remember them. */
  window.pfPassSaved = function () { changed(true); };

  // ---------- asking the server ----------
  function call(body) {
    return fetch(window.PF_API_URL, { method: 'POST', body: JSON.stringify(Object.assign({ tpin: get('pf_tpin') }, body)) })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d.ok) throw new Error(d.error || 'Request failed'); return d; });
  }
  /** force: now (a pass was saved, or the server refused something); quiet: the page loads by itself afterwards. */
  window.pfMeRefresh = function (force, quiet) {
    var pass = get('pf_tpin');
    if (!pass) { if (get('pf_me')) { set('pf_me', ''); changed(quiet); } return Promise.resolve(null); }
    var now = Date.now(), last = Number(get('pf_me_at')) || 0;
    if (!window.PF_API_URL || (now - last < (force ? 3000 : EVERY) && !quiet && now >= last)) return Promise.resolve(me());
    set('pf_me_at', String(now));
    return call({ action: 'myAccess' }).then(function (d) {
      if (get('pf_tpin') !== pass) return me();   // changed meanwhile
      set('pf_me', JSON.stringify({ fp: fp(pass), role: d.role, name: d.name, perms: d.perms }));
      changed(quiet); return me();
    }, function (e) {
      // the pass no longer works (changed, or the employee was removed); no internet or an older server: keep what is known
      if (/^Wrong Tasks pass/.test(e.message) && get('pf_tpin') === pass) { set('pf_me', ''); changed(quiet); }
      return me();
    });
  };
  /** The server refused something (config.js sees every reply): what this phone knows may be old. */
  window.pfRefused = function (error) {
    if (/^You do not have permission|^The section passes are turned off|^The manager has not chosen/.test(error) || (ownPassOpens() && /^Wrong (PIN|app key|Tasks pass)$/.test(error))) window.pfMeRefresh(true);
  };
  if (window.PF_API_URL) {
    window.pfMeRefresh();
    window.addEventListener('message', function (e) { if (e.origin === location.origin && e.data === 'pf-show') window.pfMeRefresh(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) window.pfMeRefresh(); });
  }

  // ---------- Settings > Order e-mail reader (the manager; owner, 2026-12-24) ----------
  /** The key that mail-reader/Code.gs made goes to the server from here; it is never shown again or kept on the device. */
  window.pfMailReader = function () {
    permStyle();
    var d = el('dialog', 'pfset pfperm'), form = el('form'), state = el('p', 'hint', 'Loading...'), err = el('p', 'err');
    form.appendChild(el('h2', '', 'Order e-mail reader')); form.appendChild(state); state.setAttribute('role', 'status');
    var l = el('label', '', 'The key of the reader'), i = el('input'); i.type = 'password'; i.id = 'pfMailKey'; i.autocomplete = 'off'; i.dir = 'ltr'; i.style.cssText = 'width:100%;box-sizing:border-box'; l.appendChild(i);
    l.appendChild(el('small', 'hint', 'The long key in the execution log of the reader script, after running install.')); form.appendChild(l);
    err.hidden = true; err.setAttribute('role', 'alert'); form.appendChild(err);
    var bar = el('div', 'b'); bar.appendChild(button('c', 'Close', function () { d.close(); }));
    var ok = el('button', 'ok', 'Save'); ok.type = 'submit'; bar.appendChild(ok); form.appendChild(bar);
    var show = function (r) {
      state.textContent = !r.connected ? 'Not connected yet.' : !r.last ? 'The key is saved. Waiting for the first reading: up to 15 minutes, or run readMail in the script.' : 'Connected. The e-mails were last read:';
      if (r.connected && r.last) { var t = el('bdi', '', ' ' + new Date(r.last).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })); t.dir = 'ltr'; t.setAttribute('data-no-i18n', ''); state.appendChild(t); }
    };
    form.addEventListener('submit', function (e) {
      e.preventDefault(); if (!i.value.trim() || ok.disabled) return;
      ok.disabled = true; err.hidden = true;
      call({ action: 'mailKeySave', key: i.value.trim() }).then(function (r) { i.value = ''; show(r); }, function (x) { err.textContent = x.message; err.hidden = false; }).then(function () { ok.disabled = false; });
    });
    d.appendChild(form); document.body.appendChild(d); d.addEventListener('close', function () { d.remove(); }); d.showModal();
    call({ action: 'mailKeyInit' }).then(show, function (x) { state.textContent = ''; err.textContent = x.message; err.hidden = false; });
  };

  // ---------- Settings > Employee permissions (the manager) ----------
  var LABELS = [
    ['Orders', [['fulfill', 'Fulfill orders'], ['market', 'Create Noon / Amazon orders'], ['returns', 'Returns'], ['picklist', 'Pick list']]],
    ['Products', [['check', 'Check a product'], ['receive', 'Receive purchase orders'], ['edit', 'Edit bins, expiry dates and barcodes']]],
    ['Sales and shipping', [['pos', 'POS'], ['shipments', 'Shipments'], ['retships', 'Return shipments']]],
    ['Office', [['customers', 'Customer service and shipment tracking'], ['dashboard', 'Dashboard']]]
  ];
  var ALL = [].concat.apply([], LABELS.map(function (g) { return g[1].map(function (x) { return x[0]; }); }));
  var css = '.pfperm{width:min(560px,calc(100vw - 20px))}.pfperm .hint{margin:0 0 12px;font-size:14px;line-height:1.5}' +
    '.pfperm .emp{border:2px solid #b9ecf1;border-radius:12px;margin:0 0 10px;overflow:hidden}' +
    '.pfperm .who{display:flex;align-items:center;gap:10px;width:100%;min-height:56px;padding:10px 12px;border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}' +
    '.pfperm .who b{display:block;font-size:17px}.pfperm .who small{color:#6b5f62;font-size:13px}.pfperm .who span.t{flex:1;min-width:0}' +
    '.pfperm .who::after{content:"\\25BE"}.pfperm .who[aria-expanded=true]::after{content:"\\25B4"}' +
    '.pfperm .body{padding:0 12px 12px}.pfperm h3{font-size:13px;color:#6b5f62;margin:12px 0 2px}' +
    '.pfperm label.p{display:flex;align-items:center;gap:10px;min-height:44px;margin:0;font-size:16px;font-weight:500;color:inherit;cursor:pointer}' +
    '.pfperm label.p input{flex:none;width:22px;height:22px;margin:0;accent-color:#e3031b}' +
    '.pfperm .row{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.pfperm .row button{flex:1 1 auto;min-height:44px;padding:8px 14px;border-radius:10px;border:2px solid #b9ecf1;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer}' +
    '.pfperm .row button.sv{background:#e3031b;border-color:#e3031b;color:#fff}.pfperm button:disabled{opacity:.55;cursor:default}' +
    '.pfperm .shared{border-top:2px solid #b9ecf1;margin-top:16px;padding-top:14px}' +
    '.pfperm .err{color:#b00016;font-weight:600;margin:8px 0 0}.pfperm .err.good{color:#15803d}' +
    '@media (prefers-color-scheme:dark){.pfperm .who small,.pfperm h3{color:#8fb0b3}.pfperm .emp,.pfperm .row button,.pfperm .shared{border-color:#27403f}' +
    '.pfperm label.p{color:inherit}.pfperm label.p input{accent-color:#ff4a5c}.pfperm .row button.sv{background:#ff4a5c;border-color:#ff4a5c;color:#1a0508}.pfperm .err{color:#ff8a96}.pfperm .err.good{color:#4ade80}}';
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function button(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function named(e, name) { var n = e.appendChild(el('bdi', '', name)); n.setAttribute('data-no-i18n', ''); return e; }
  var T = function (s) { return window.pfT ? window.pfT(s) : s; };

  function permStyle() {
    if (!document.getElementById('pfperm-css')) { var st = el('style'); st.id = 'pfperm-css'; st.textContent = css; document.head.appendChild(st); }
    window.pfSettingsStyle();
  }
  window.pfPermissions = function () {
    permStyle();
    var d = el('dialog', 'pfset pfperm'), form = el('form'), body = el('div'), dirty = {};
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    form.appendChild(el('h2', '', 'Employee permissions'));
    form.appendChild(body);
    var bar = el('div', 'b'); bar.appendChild(button('c', 'Close', close)); form.appendChild(bar);
    d.appendChild(form); document.body.appendChild(d);
    d.addEventListener('close', function () { d.remove(); });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });   // Esc / Back also asks first
    d.showModal();
    load();

    function close() {
      if (!Object.keys(dirty).length) { d.close(); return; }
      window.pfConfirm('Close without saving the changes?', { ok: 'Close without saving', danger: true }).then(function (yes) { if (yes) d.close(); });
    }
    function load() {
      body.textContent = ''; body.appendChild(el('p', 'hint', 'Loading...'));
      call({ action: 'permsInit' }).then(draw, function (e) {
        window.pfEmpty(body, { icon: '⚠️', kind: 'err', text: e.message, button: 'Try again', onClick: load });
      });
    }
    function summary(x) {
      return !x.perms ? 'Not chosen yet: uses the shared section passes' : x.perms.length === ALL.length ? 'Everything allowed'
        : !x.perms.length ? 'Own tasks only' : x.perms.length + ' of ' + ALL.length + ' allowed';
    }
    function draw(data) {
      body.textContent = ''; dirty = {};
      body.appendChild(el('p', 'hint', 'Choose what each employee may open. They enter their own pass once in Settings (Tasks pass), and it opens only what you allow. Their own tasks are always open.'));
      if (!data.staff.length) window.pfEmpty(body.appendChild(el('div')), { icon: '👤', text: 'No employees yet.\nAdd them in Tasks, each with their own pass.' });
      data.staff.forEach(function (x) { body.appendChild(card(x, data)); });
      if (data.staff.length || !data.shared) body.appendChild(shared(data));
    }
    function card(x, data) {
      var c = el('div', 'emp'), t = el('span', 't'), sum = el('small', '', summary(x)), box = el('div', 'body'), ticks = {};
      t.appendChild(named(el('b'), x.name)); t.appendChild(sum);
      var who = button('who', '', function () { box.hidden = !box.hidden; who.setAttribute('aria-expanded', String(!box.hidden)); });
      who.appendChild(t); who.setAttribute('aria-expanded', 'false');
      box.hidden = true;
      LABELS.forEach(function (g) {
        box.appendChild(el('h3', '', g[0]));
        g[1].forEach(function (p) {
          var l = el('label', 'p'), i = el('input'); i.type = 'checkbox'; i.value = p[0];
          i.addEventListener('change', mark);
          ticks[p[0]] = i; l.appendChild(i); l.appendChild(el('span', '', p[1])); box.appendChild(l);
        });
      });
      var err = el('p', 'err'); err.hidden = true; err.setAttribute('role', 'alert');
      var save = button('sv', 'Save', function () { send(ALL.filter(function (k) { return ticks[k].checked; })); });
      var back = button('', 'Back to the shared passes', function () { send(null); });
      var row = el('div', 'row');
      row.appendChild(button('', 'Select all', function () { every(true); })); row.appendChild(button('', 'Clear', function () { every(false); }));
      row.appendChild(back); row.appendChild(save);
      box.appendChild(err); box.appendChild(row);
      c.appendChild(who); c.appendChild(box);
      paint();
      return c;

      function mark() { dirty[x.id] = 1; err.hidden = true; save.disabled = false; }
      function every(on) { ALL.forEach(function (k) { ticks[k].checked = on; }); mark(); }
      function paint() {   // not chosen yet: everything ticked, so the manager removes; nothing changes before Save
        ALL.forEach(function (k) { ticks[k].checked = !x.perms || x.perms.indexOf(k) !== -1; });
        sum.textContent = summary(x); back.hidden = !x.perms || !data.shared; save.disabled = !!x.perms; delete dirty[x.id];
      }
      function send(perms) {
        save.disabled = back.disabled = true; err.hidden = true; err.className = 'err';
        call({ action: 'permsSave', id: x.id, perms: perms }).then(function (r) {
          x.perms = r.perms; paint(); back.disabled = false;
          err.textContent = 'Permissions saved'; err.className = 'err good'; err.hidden = false;   // here: a floating message would be behind this window
        }, function (e) { save.disabled = back.disabled = false; err.textContent = e.message; err.hidden = false; });
      }
    }
    function shared(data) {
      var s = el('div', 'shared'), f = el('div', 'fld', 'Shared section passes'), r = el('div', 'lang'), err = el('p', 'err');
      err.hidden = true; err.setAttribute('role', 'alert');
      [[true, 'Working'], [false, 'Turned off']].forEach(function (o) {
        var b = button(data.shared === o[0] ? 'on' : '', o[1], function () { turn(o[0]); });
        b.setAttribute('aria-pressed', String(data.shared === o[0])); r.appendChild(b);
      });
      f.appendChild(r);
      f.appendChild(el('small', 'hint', 'The POS, Orders and Shipments passes that everyone knows. While they are on, whoever knows them can open those sections without your permissions. Turn them off once every employee uses their own pass.'));
      s.appendChild(f); s.appendChild(err);
      return s;

      function turn(on) {
        if (on === data.shared) return;
        var none = data.staff.filter(function (x) { return !x.perms; }).map(function (x) { return x.name; });
        var ask = on ? Promise.resolve(true) : window.pfConfirm(T('Turn off the shared section passes?') + '\n' +
          T('Every phone that uses them stops until its employee enters their own pass in Settings. You can turn them on again at any time.') +
          (none.length ? '\n\n' + T('You have not chosen permissions for:') + ' ' + none.join('، ') : ''), { ok: 'Turn off', danger: true });
        ask.then(function (yes) {
          if (!yes) return;
          r.querySelectorAll('button').forEach(function (b) { b.disabled = true; }); err.hidden = true;
          call({ action: 'sharedPasses', on: on }).then(function (a) {
            data.shared = a.shared;
            var fresh = shared(data); s.replaceWith(fresh);
            body.querySelectorAll('.emp').forEach(function (c, i) {   // "Back to the shared passes" only while they are on
              var x = data.staff[i]; c.querySelectorAll('.row button')[2].hidden = !x.perms || !data.shared;
            });
          }, function (e) { r.querySelectorAll('button').forEach(function (b) { b.disabled = false; }); err.textContent = e.message; err.hidden = false; });
        });
      }
    }
  };
})();
