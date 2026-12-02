/* Torque Talk VDP widget — release 1. Lazy: nothing loads until the visitor opens it. No forms, no contact fields.
   All text is inserted with textContent (no HTML injection). Hidden entirely when the function reports disabled. */
(function () {
  'use strict';
  var ENDPOINT = '/.netlify/functions/torque-talk';
  // DRAFT notice text: final wording waits on Decision C (notice v3 short form; UNKNOWNs U1-U6) and legal review.
  var NOTICE = 'Torque Talk is an AI assistant. It can make mistakes \u2014 confirm details with the dealer. ' +
    'Please don\u2019t enter personal or financial information. Messages are sent to our AI provider to generate replies ' +
    'and aren\u2019t saved by Torque Hub. See our privacy policy for details.';
  var MAX_CHARS = 1500;

  // Sealed preview: a participant opens the page with #tt-pass=<pass>. The fragment is never sent to any server; the widget
  // keeps the pass for this tab only (sessionStorage) and removes it from the address bar. No pass → the function refuses
  // and the widget stays hidden.
  var PASS_KEY = 'torque-talk-pass';
  function previewPass() {
    var m = /(?:^#|&)tt-pass=([A-Za-z0-9_.-]{20,300})/.exec(window.location.hash || '');
    if (m) {
      try { window.sessionStorage.setItem(PASS_KEY, m[1]); } catch (e) {}
      try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) {}
      return m[1];
    }
    try { return window.sessionStorage.getItem(PASS_KEY); } catch (e) { return null; }
  }
  function authHeaders(pass, extra) {
    var h = extra || {};
    if (pass) h['X-Torque-Talk-Pass'] = pass;
    return h;
  }

  function pageStock() {
    var vals = new URLSearchParams(window.location.search).getAll('stock');
    return vals.length === 1 && /^[A-Za-z0-9][A-Za-z0-9-]{1,23}$/.test(vals[0]) ? vals[0] : null;
  }

  function h(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text) e.textContent = text;
    return e;
  }

  var CSS = '#tt-root{position:fixed;right:16px;bottom:16px;z-index:9999;font:14px/1.4 system-ui,sans-serif;max-width:calc(100vw - 32px)}' +
    '#tt-open{background:#111;color:#fff;border:0;border-radius:24px;padding:10px 16px;cursor:pointer}' +
    '#tt-panel{width:340px;max-width:100%;background:#fff;color:#111;border:1px solid #ccc;border-radius:12px;padding:12px;margin-bottom:8px;box-shadow:0 6px 24px rgba(0,0,0,.18)}' +
    '#tt-notice{font-size:12px;color:#555;margin:0 0 8px}#tt-log{max-height:300px;overflow-y:auto;margin-bottom:8px}' +
    '#tt-log p{margin:6px 0;padding:6px 8px;border-radius:8px;white-space:pre-wrap}.tt-user{background:#eef;text-align:right}.tt-assistant{background:#f4f4f4}' +
    '#tt-input{width:100%;box-sizing:border-box;resize:vertical}#tt-send{margin-top:6px;float:right}';

  function mount(stock, pass) {
    var style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    var state = { token: null, history: [], busy: false };
    var root = h('div', { id: 'tt-root', 'data-tt': '1' });
    var launcher = h('button', { type: 'button', id: 'tt-open', 'aria-expanded': 'false' }, 'Ask about this unit');
    var panel = h('div', { id: 'tt-panel', role: 'dialog', 'aria-label': 'Torque Talk', hidden: '' });
    var notice = h('p', { id: 'tt-notice' }, NOTICE);
    var log = h('div', { id: 'tt-log', 'aria-live': 'polite' });
    var input = h('textarea', { id: 'tt-input', rows: '2', maxlength: String(MAX_CHARS), 'aria-label': 'Your question', autocomplete: 'off' });
    var send = h('button', { type: 'button', id: 'tt-send' }, 'Send');
    panel.appendChild(notice); panel.appendChild(log); panel.appendChild(input); panel.appendChild(send);
    root.appendChild(launcher); root.appendChild(panel);
    document.body.appendChild(root);

    function line(role, text) { log.appendChild(h('p', { 'class': 'tt-' + role }, text)); log.scrollTop = log.scrollHeight; }
    function hideAll() { root.remove(); }

    launcher.addEventListener('click', function () {
      var open = panel.hasAttribute('hidden');
      if (open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', '');
      launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) input.focus();
    });

    function ask() {
      var text = input.value.trim();
      if (!text || state.busy) return;
      state.busy = true; send.disabled = true; input.value = '';
      line('user', text);
      fetch(ENDPOINT, {
        method: 'POST', headers: authHeaders(pass, { 'Content-Type': 'application/json' }), credentials: 'omit',
        body: JSON.stringify({ stock: stock, message: text, token: state.token, history: state.history }),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; });
      }).then(function (r) {
        if ((r.status === 503 || r.status === 403) && r.body && r.body.enabled === false) { hideAll(); return; }
        if (r.body && typeof r.body.reply === 'string') line('assistant', r.body.reply);
        else line('assistant', 'Torque Talk is unavailable right now. Please use the Call button on this page.');
        if (r.body && r.body.token) {
          if (r.body.token !== state.token) state.history = [];
          state.token = r.body.token;
        }
        if (r.body && Array.isArray(r.body.turns)) state.history = state.history.concat(r.body.turns);
      }).catch(function () {
        line('assistant', 'Torque Talk is unavailable right now. Please use the Call button on this page.');
      }).then(function () { state.busy = false; send.disabled = false; });
    }
    send.addEventListener('click', ask);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
  }

  function init() {
    var stock = pageStock();
    if (!stock) return;
    var pass = previewPass();
    // Availability check: no provider call, no ledger use. Disabled or error → widget never appears.
    fetch(ENDPOINT, { method: 'GET', credentials: 'omit', headers: authHeaders(pass) }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.enabled === true) mount(stock, pass); })
      .catch(function () { /* stay hidden */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
