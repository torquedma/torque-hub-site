/* Torque Talk VDP widget — release 1.1. A "Torque Talk" button in the VDP headline, beside the dealer and location; the chat
   opens as a panel (desktop) or bottom sheet (mobile). No floating launcher. No forms, no contact fields. All text is inserted
   with textContent (no HTML injection). Hidden entirely when the function reports disabled, when the page has no
   #tt-slot mount point, or on a sold / no-longer-listed page. */
(function () {
  'use strict';
  var ENDPOINT = '/.netlify/functions/torque-talk';
  // DRAFT notice text: final wording waits on Decision C (notice v3 short form; UNKNOWNs U1-U6) and legal review.
  var NOTICE = 'Torque Talk is an AI assistant. It can make mistakes — confirm details with the dealer. ' +
    'Please don’t enter personal or financial information. Messages are sent to our AI provider to generate replies ' +
    'and aren’t saved by Torque Hub. See our privacy policy for details.';
  var PLACEHOLDER = 'Ask me about this listing...';
  var MAX_CHARS = 1500;
  var UNAVAILABLE = 'Torque Talk is unavailable right now. Please use the Call button on this page.';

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

  var CSS =
    '#tt-open{display:inline-flex;align-items:center;gap:6px;min-height:44px;padding:0 16px;margin-left:4px;border:1px solid #f97316;' +
      'border-radius:999px;background:rgba(249,115,22,.12);color:#fff;font:700 13px/1 system-ui,sans-serif;letter-spacing:.04em;' +
      'text-transform:uppercase;cursor:pointer;white-space:nowrap}' +
    '#tt-open:hover,#tt-open[aria-expanded="true"]{background:#f97316}' +
    '#tt-open:focus-visible,#tt-send:focus-visible,#tt-close:focus-visible{outline:2px solid #fff;outline-offset:2px}' +
    '#tt-panel{position:fixed;right:24px;top:96px;z-index:10000;width:380px;max-width:calc(100vw - 32px);max-height:calc(100vh - 120px);' +
      'display:flex;flex-direction:column;background:#fff;color:#111827;border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,.35);' +
      'font:14px/1.45 system-ui,sans-serif;overflow:hidden}' +
    '#tt-panel[hidden]{display:none}' +
    '#tt-head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:#111827;color:#fff;font-weight:800}' +
    '#tt-close{min-width:44px;min-height:44px;border:0;background:transparent;color:#fff;font-size:22px;cursor:pointer}' +
    '#tt-notice{font-size:12px;color:#555;margin:0;padding:10px 14px 0}' +
    '#tt-log{flex:1;overflow-y:auto;padding:8px 14px;min-height:120px}' +
    '#tt-log p{margin:6px 0;padding:8px 10px;border-radius:10px;white-space:pre-wrap}' +
    '.tt-user{background:#eef2ff;margin-left:32px!important}.tt-assistant{background:#f3f4f6;margin-right:32px!important}' +
    '#tt-form{display:flex;gap:8px;align-items:flex-end;padding:10px 14px 14px;border-top:1px solid #e5e7eb}' +
    '#tt-input{flex:1;box-sizing:border-box;min-height:44px;max-height:120px;resize:none;padding:10px 12px;border:1px solid #d1d5db;' +
      'border-radius:10px;font:15px/1.4 system-ui,sans-serif;color:#111827;background:#fff}' +
    '#tt-input::placeholder{color:#9ca3af;opacity:1}' +
    '#tt-send{min-height:44px;padding:0 16px;border:0;border-radius:10px;background:#f97316;color:#fff;font-weight:800;cursor:pointer}' +
    '#tt-send:disabled{opacity:.6;cursor:default}' +
    '@media (max-width:640px){#tt-open{margin-left:0}' +
      '#tt-panel{left:0;right:0;top:auto;bottom:0;width:100%;max-width:100%;max-height:85vh;border-radius:16px 16px 0 0}}';

  function mount(slot, stock, pass) {
    var style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    var state = { token: null, history: [], busy: false };
    var launcher = h('button', { type: 'button', id: 'tt-open', 'aria-expanded': 'false', 'aria-controls': 'tt-panel' }, 'Torque Talk');
    var panel = h('div', { id: 'tt-panel', role: 'dialog', 'aria-label': 'Torque Talk', hidden: '' });
    var head = h('div', { id: 'tt-head' });
    head.appendChild(h('span', null, 'Torque Talk'));
    var close = h('button', { type: 'button', id: 'tt-close', 'aria-label': 'Close Torque Talk' }, '×');
    head.appendChild(close);
    var notice = h('p', { id: 'tt-notice' }, NOTICE);
    var log = h('div', { id: 'tt-log', 'aria-live': 'polite' });
    var form = h('div', { id: 'tt-form' });
    var input = h('textarea', { id: 'tt-input', rows: '1', maxlength: String(MAX_CHARS), placeholder: PLACEHOLDER,
      'aria-label': 'Your question', autocomplete: 'off' });
    var send = h('button', { type: 'button', id: 'tt-send' }, 'Send');
    form.appendChild(input); form.appendChild(send);
    panel.appendChild(head); panel.appendChild(notice); panel.appendChild(log); panel.appendChild(form);
    slot.appendChild(launcher);
    document.body.appendChild(panel);

    function line(role, text) { log.appendChild(h('p', { 'class': 'tt-' + role }, text)); log.scrollTop = log.scrollHeight; }
    function hideAll() { launcher.remove(); panel.remove(); }
    function setOpen(open) {
      if (open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', '');
      launcher.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) input.focus(); else launcher.focus();
    }

    launcher.addEventListener('click', function () { setOpen(panel.hasAttribute('hidden')); });
    close.addEventListener('click', function () { setOpen(false); });
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });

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
        else line('assistant', UNAVAILABLE);
        if (r.body && r.body.token) {
          if (r.body.token !== state.token) state.history = [];
          state.token = r.body.token;
        }
        if (r.body && Array.isArray(r.body.turns)) state.history = state.history.concat(r.body.turns);
      }).catch(function () {
        line('assistant', UNAVAILABLE);
      }).then(function () { state.busy = false; send.disabled = false; });
    }
    send.addEventListener('click', ask);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });
  }

  function init() {
    var slot = document.getElementById('tt-slot');
    var stock = pageStock();
    if (!slot || !stock) return;
    if (document.getElementById('sold-banner-tpl')) return;          // sold / no longer listed page
    var pass = previewPass();
    // Before public launch the availability check runs only for pass holders, so ordinary visitors cause no function call.
    if (!pass && slot.getAttribute('data-tt-public') !== '1') return;
    // Availability check: no provider call, no ledger use. Disabled or error → widget never appears.
    fetch(ENDPOINT, { method: 'GET', credentials: 'omit', headers: authHeaders(pass) }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.enabled === true) mount(slot, stock, pass); })
      .catch(function () { /* stay hidden */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
