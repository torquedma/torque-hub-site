/* Torque Talk VDP widget — release 1.3 (B2: conversation panel styled as a Walkaround info card; card-style reply formatting).
   Release 1.2 (Owner-approved dynamic interface): A permanently visible "Torque Talk" message bar in
   the VDP headline (dark, subtle conversation icon, faded placeholder chosen from the listing's existing inventory
   classification). Typing a question and sending opens the conversation panel (desktop) or bottom sheet (mobile).
   No floating launcher. No forms, no contact fields. All text is inserted with textContent (no HTML injection). Hidden
   entirely when the function reports disabled, when the page has no #tt-slot mount point, or on a sold / no-longer-listed page. */
(function (root) {
  'use strict';

  // ---- Placeholder noun from the listing's existing classification (category + subcategory). No stock numbers. ----
  var CATEGORY_NOUN = { trucks: 'truck', trailers: 'trailer' };
  var VAN_RE = /\bvan\b/i;
  var GENERIC_SUB_RE = /(^|\b)(other|attachment|equipment)(\b|$)|[&\/]/i;
  var ACRONYM = { suv: 'SUV', utv: 'UTV', atv: 'ATV' };
  function nounFor(category, subcategory) {
    var cat = String(category || '').trim().toLowerCase();
    var sub = String(subcategory || '').trim();
    if (cat === 'trucks') return VAN_RE.test(sub) ? 'van' : 'truck';
    if (CATEGORY_NOUN[cat]) return CATEGORY_NOUN[cat];
    if (sub && !GENERIC_SUB_RE.test(sub) && /^[A-Za-z][A-Za-z -]{1,40}$/.test(sub)) {
      return sub.split(/\s+/).map(function (w) { var l = w.toLowerCase(); return ACRONYM[l] || l; }).join(' ');
    }
    return null;
  }
  function placeholderFor(scope, category, subcategory) {
    if (scope === 'site') return 'Ask me anything about Torque Hub...';
    var n = nounFor(category, subcategory);
    return 'Ask me anything about this ' + (n || 'listing') + '...';
  }
  // Netlify-protected previews (B6.1 login): on a non-production Netlify host (branch alias or deploy permalink, never
  // main-- or the production domain) Netlify's own preview password guards the page and this function. There the widget
  // checks availability without a pass and sends same-origin credentials so Netlify's login cookie reaches the function.
  // Production hosts keep the original behaviour (pass or data-tt-public only; credentials omitted).
  function netlifyPreviewHost(host) {
    return /^[a-z0-9-]+--torque-hub-site\.netlify\.app$/.test(host) && !/^main--/.test(host);
  }
  // Reply formatting patterns (defined before the module export so offline tests exercise the same code).
  var BULLET_RE = /^\s*(?:[-*•])\s+(.*)$/;
  var LINK_PATH_RE = /^\/vehicle\.html\?stock=[A-Za-z0-9-]{3,24}$/;
  var STOCK_SPLIT_RE = /\b([A-Z]{2,4}-[A-Z0-9]{3,12})\b/;
  if (typeof module !== 'undefined' && module.exports) { module.exports = { nounFor: nounFor, placeholderFor: placeholderFor, netlifyPreviewHost: netlifyPreviewHost, formatReply: formatReply }; }
  if (typeof document === 'undefined') return;

  var ENDPOINT = '/.netlify/functions/torque-talk';
  // DRAFT notice text: final wording waits on Decision C (notice v3 short form; UNKNOWNs U1-U6) and legal review.
  var NOTICE = 'Torque Talk is an AI assistant. It can make mistakes — confirm details with the dealer. ' +
    'Please don’t enter personal or financial information. Messages are sent to our AI provider to generate replies ' +
    'and aren’t saved by Torque Hub. See our privacy policy for details.';
  var MAX_CHARS = 1500;
  var UNAVAILABLE = 'Torque Talk is unavailable right now. Please use the Call button on this page.';
  var SVG_NS = 'http://www.w3.org/2000/svg';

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
  var PREVIEW_HOST = typeof window !== 'undefined' && window.location ? netlifyPreviewHost(window.location.hostname) : false;
  var CREDENTIALS = PREVIEW_HOST ? 'same-origin' : 'omit';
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
  // Subtle chat-bubble icon, built as SVG nodes (no markup strings).
  function chatIcon(size) {
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false');
    var p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6A.5.5 0 0 1 5 19.2V16h0A2.5 2.5 0 0 1 4 13.5z');
    p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1.7'); p.setAttribute('stroke-linejoin', 'round');
    s.appendChild(p);
    return s;
  }
  function sendIcon() {
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '18'); s.setAttribute('height', '18'); s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M4 12h14M13 6l6 6-6 6'); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
    s.appendChild(p);
    return s;
  }

  var CSS =
    // Inline bar (always visible once enabled)
    '#tt-bar{display:flex;align-items:center;gap:10px;margin-top:12px;max-width:640px;min-height:48px;padding:4px 6px 4px 14px;' +
      'background:#0f1626;border:2px solid var(--wa-blue,#2563A8);border-radius:var(--radius,14px);box-sizing:border-box;transition:border-color .2s,box-shadow .2s}' +   // B5-C: Walkaround-card trim (Owner, Chief 1)
    '#tt-bar:focus-within{border-color:var(--wa-blue,#2563A8);box-shadow:0 0 0 3px rgba(37,99,168,.25)}' +
    '#tt-brand{display:flex;align-items:center;gap:6px;color:#f97316;font:800 11px/1 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}' +
    '#tt-brand svg{color:#94a3b8}' +
    '#tt-bar-input{flex:1;min-width:0;height:40px;border:0;outline:0;background:transparent;color:#f1f5f9;font:15px/1.3 system-ui,sans-serif}' +
    '#tt-bar-input::placeholder,#tt-input::placeholder{color:#64748b;opacity:1}' +
    '#tt-bar-send,#tt-send{display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:40px;border:0;border-radius:10px;' +
      'background:rgba(249,115,22,.14);color:#f97316;cursor:pointer}' +
    '#tt-bar-send:hover,#tt-send:hover{background:#f97316;color:#fff}' +
    '#tt-bar-send:disabled,#tt-send:disabled{opacity:.5;cursor:default}' +
    '#tt-bar-send:focus-visible,#tt-send:focus-visible,#tt-close:focus-visible{outline:2px solid #f97316;outline-offset:2px}' +
    // Conversation panel — styled as a Walkaround info card (release 1.3, Owner direction): bright cool-white card, 2px Torque-blue
    // border, deep-navy text, blue uppercase card head with a blue-tinted divider, compact 13–14px body, blue bullets (the page's
    // --wa-* tokens, with the same values as fallbacks).
    '#tt-panel{position:fixed;right:24px;top:96px;z-index:10000;width:420px;max-width:calc(100vw - 32px);max-height:calc(100vh - 120px);' +
      'display:flex;flex-direction:column;background:var(--wa-card-bg,#FAFBFC);color:var(--wa-card-ink,#111827);' +
      'border:2px solid var(--wa-blue,#2563A8);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.45);' +
      'font:14px/1.55 "Barlow",system-ui,sans-serif;overflow:hidden}' +
    '#tt-panel[hidden]{display:none}' +
    '#tt-head{display:flex;align-items:center;justify-content:space-between;padding:6px 6px 6px 18px;border-bottom:1px solid var(--wa-card-line,rgba(37,99,168,.22))}' +
    '#tt-title{display:flex;align-items:center;gap:8px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;font-size:13px;color:var(--wa-blue,#2563A8)}' +
    '#tt-close{min-width:44px;min-height:44px;border:0;background:transparent;color:#64748b;font-size:22px;cursor:pointer}' +
    '#tt-close:hover{color:var(--wa-blue,#2563A8)}' +
    '#tt-notice{font-size:11.5px;line-height:1.45;color:#64748b;margin:0;padding:10px 18px 0}' +
    '#tt-log{flex:1;overflow-y:auto;padding:6px 18px 10px;min-height:120px}' +
    '.tt-user{margin:12px 0 0 auto;max-width:85%;width:fit-content;padding:8px 12px;border-radius:12px;background:rgba(37,99,168,.08);' +
      'border:1px solid var(--wa-card-line,rgba(37,99,168,.22));font-weight:600;font-size:13.5px;white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.tt-assistant{margin:10px 0 0;padding:2px 0 10px 12px;border-left:3px solid var(--wa-blue,#2563A8);font-size:13.5px;line-height:1.55;overflow-wrap:anywhere}' +
    '.tt-assistant p{margin:0 0 6px}.tt-assistant p:last-child{margin-bottom:0}' +
    '.tt-assistant ul{list-style:none;margin:0 0 6px;padding:0;display:flex;flex-direction:column;gap:4px}' +
    '.tt-assistant li{position:relative;padding-left:16px}' +
    '.tt-assistant li::before{content:"\\2022";position:absolute;left:2px;color:var(--wa-blue,#2563A8);font-weight:800}' +
    '.tt-assistant strong{font-weight:800;color:var(--wa-card-ink,#111827)}' +
    '.tt-pending{color:#64748b;font-style:italic}' +
    '#tt-form{display:flex;gap:8px;align-items:flex-end;padding:10px 12px 14px;border-top:1px solid var(--wa-card-line,rgba(37,99,168,.22))}' +
    '#tt-input{flex:1;box-sizing:border-box;min-height:44px;max-height:120px;resize:none;padding:11px 12px;border:1px solid rgba(37,99,168,.30);' +
      'border-radius:12px;font:15px/1.4 "Barlow",system-ui,sans-serif;color:var(--wa-card-ink,#111827);background:#fff;outline:0}' +
    '#tt-input:focus{border-color:var(--wa-blue,#2563A8);box-shadow:0 0 0 3px rgba(37,99,168,.15)}' +
    '#tt-send{background:rgba(37,99,168,.10);color:var(--wa-blue,#2563A8)}#tt-send:hover{background:var(--wa-blue,#2563A8);color:#fff}' +
    '#tt-send:focus-visible,#tt-close:focus-visible{outline-color:var(--wa-blue,#2563A8)}' +
    '.tt-assistant a.tt-link{color:var(--wa-blue,#2563A8);font-weight:700;text-decoration:underline;text-underline-offset:2px}' +
    '@media (max-width:640px){#tt-bar{max-width:100%;flex-wrap:wrap;row-gap:0;padding:8px 6px 4px 12px}' +
      '#tt-brand{flex-basis:100%;font-size:10.5px}#tt-bar-input,#tt-input{font-size:16px}' +
      '#tt-panel{left:0;right:0;top:auto;bottom:0;width:100%;max-width:100%;max-height:85vh;border-radius:18px 18px 0 0;border-bottom:0}' +
      '#tt-head{padding-left:16px}#tt-title{font-size:15px;letter-spacing:.055em}#tt-log{padding:4px 16px 10px}' +
      '.tt-assistant,.tt-user{font-size:13px}.tt-assistant{line-height:1.42}}';

  // Reply formatting (release 1.3): plain-text replies become card-style paragraphs and blue-bulleted lists, and **bold**
  // spans become <strong>. Built only with createElement + textContent — never HTML strings — so no markup in a reply can
  // render or execute. Lines starting "- ", "* " or "• " are list items; "### x" headings are shown as bold text.
  // B7: clickable listing links. The server sends links only for stock numbers it verified live this turn; each becomes an
  // <a> to that listing on this same site (path checked against a fixed shape; built with createElement, never HTML).
  function linkMap(links) {
    var m = {};
    (Array.isArray(links) ? links : []).forEach(function (l) {
      if (l && typeof l.stock === 'string' && typeof l.path === 'string' && LINK_PATH_RE.test(l.path)) m[l.stock.toUpperCase()] = l.path;
    });
    return m;
  }
  function appendText(parent, text, links) {
    var parts = String(text).split(STOCK_SPLIT_RE);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var path = i % 2 === 1 ? links[parts[i].toUpperCase()] : null;
      if (path) {
        var a = document.createElement('a');
        a.href = path; a.target = '_blank'; a.rel = 'noopener'; a.className = 'tt-link'; a.textContent = parts[i];
        parent.appendChild(a);
      } else parent.appendChild(document.createTextNode(parts[i]));
    }
  }
  // B7.1: *single-asterisk* or _underscore_ emphasis becomes <em> (no raw asterisks shown).
  function appendEm(parent, text, links) {
    var parts = String(text).split(/(?:^|(?=\W))\*(?!\s)([^*\n]+?)\*(?!\w)|\b_([^_\n]+?)_\b/);
    for (var i = 0; i < parts.length; i += 3) {
      if (parts[i]) appendText(parent, parts[i], links);
      var em = parts[i + 1] || parts[i + 2];
      if (em) { var e = document.createElement('em'); appendText(e, em, links); parent.appendChild(e); }
    }
  }
  function appendInline(parent, text, links) {
    var parts = String(text).split(/\*\*(.+?)\*\*/);
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (i % 2 === 1) { var s = document.createElement('strong'); appendEm(s, parts[i], links || {}); parent.appendChild(s); }
      else appendEm(parent, parts[i], links || {});
    }
  }
  function formatReply(text, links) {
    links = linkMap(links);
    var frag = document.createDocumentFragment();
    var list = null, para = null;
    String(text || '').split(/\r?\n/).forEach(function (raw) {
      var ln = raw.replace(/^\s*#{1,6}\s+(.*)$/, '**$1**');
      var m = BULLET_RE.exec(ln);
      if (m) {
        para = null;
        if (!list) { list = document.createElement('ul'); frag.appendChild(list); }
        var li = document.createElement('li'); appendInline(li, m[1], links); list.appendChild(li);
      } else if (!ln.trim()) {
        list = null; para = null;
      } else {
        list = null;
        if (!para) { para = document.createElement('p'); frag.appendChild(para); } else para.appendChild(document.createTextNode(' '));
        appendInline(para, ln.trim(), links);
      }
    });
    return frag;
  }

  function mount(slot, stock, pass) {
    var style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    var unit = window.__VDP_UNIT__ || {};
    var placeholder = placeholderFor(slot.getAttribute('data-tt-scope'), unit.category, unit.subcategory);
    var state = { token: null, history: [], busy: false };

    // Inline bar
    var bar = h('div', { id: 'tt-bar', role: 'search', 'aria-label': 'Torque Talk' });
    var brand = h('div', { id: 'tt-brand' });
    brand.appendChild(chatIcon('18')); brand.appendChild(h('span', null, 'Torque Talk'));
    var barInput = h('input', { id: 'tt-bar-input', type: 'text', maxlength: String(MAX_CHARS), placeholder: placeholder,
      'aria-label': placeholder, autocomplete: 'off', enterkeyhint: 'send' });
    var barSend = h('button', { type: 'button', id: 'tt-bar-send', 'aria-label': 'Ask Torque Talk' });
    barSend.appendChild(sendIcon());
    bar.appendChild(brand); bar.appendChild(barInput); bar.appendChild(barSend);

    // Conversation panel
    var panel = h('div', { id: 'tt-panel', role: 'dialog', 'aria-label': 'Torque Talk', hidden: '' });
    var head = h('div', { id: 'tt-head' });
    var title = h('div', { id: 'tt-title' });
    title.appendChild(chatIcon('16')); title.appendChild(h('span', null, 'Torque Talk'));
    var close = h('button', { type: 'button', id: 'tt-close', 'aria-label': 'Close Torque Talk' }, '×');
    head.appendChild(title); head.appendChild(close);
    var notice = h('p', { id: 'tt-notice' }, NOTICE);
    var log = h('div', { id: 'tt-log', 'aria-live': 'polite' });
    var form = h('div', { id: 'tt-form' });
    var input = h('textarea', { id: 'tt-input', rows: '1', maxlength: String(MAX_CHARS), placeholder: placeholder,
      'aria-label': 'Your question', autocomplete: 'off' });
    var send = h('button', { type: 'button', id: 'tt-send', 'aria-label': 'Send' });
    send.appendChild(sendIcon());
    form.appendChild(input); form.appendChild(send);
    panel.appendChild(head); panel.appendChild(notice); panel.appendChild(log); panel.appendChild(form);

    slot.appendChild(bar);
    document.body.appendChild(panel);

    function line(role, text, links) {
      var el;
      if (role === 'assistant') { el = h('div', { 'class': 'tt-assistant' }); el.appendChild(formatReply(text, links)); }
      else el = h('p', { 'class': 'tt-' + role }, text);
      log.appendChild(el); log.scrollTop = log.scrollHeight; return el;
    }
    function hideAll() { bar.remove(); panel.remove(); }
    function setOpen(open) {
      if (open) panel.removeAttribute('hidden'); else panel.setAttribute('hidden', '');
      if (open) input.focus(); else barInput.focus();
    }
    close.addEventListener('click', function () { setOpen(false); });
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });

    function ask(raw) {
      var text = String(raw || '').trim();
      if (!text || state.busy) return;
      state.busy = true; send.disabled = true; barSend.disabled = true;
      setOpen(true);
      line('user', text);
      var pending = line('assistant tt-pending', 'Thinking…');
      fetch(ENDPOINT, {
        method: 'POST', headers: authHeaders(pass, { 'Content-Type': 'application/json' }), credentials: CREDENTIALS,
        body: JSON.stringify({ stock: stock, message: text, token: state.token, history: state.history }),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; });
      }).then(function (r) {
        pending.remove();
        if ((r.status === 503 || r.status === 403) && r.body && r.body.enabled === false) { hideAll(); return; }
        if (r.body && typeof r.body.reply === 'string') line('assistant', r.body.reply, r.body.links);
        else line('assistant', UNAVAILABLE);
        if (r.body && r.body.token) {
          if (r.body.token !== state.token) state.history = [];
          state.token = r.body.token;
        }
        if (r.body && Array.isArray(r.body.turns)) state.history = state.history.concat(r.body.turns);
      }).catch(function () {
        pending.remove();
        line('assistant', UNAVAILABLE);
      }).then(function () { state.busy = false; send.disabled = false; barSend.disabled = false; });
    }
    function fromBar() { var t = barInput.value; barInput.value = ''; ask(t); }
    function fromPanel() { var t = input.value; input.value = ''; ask(t); }
    barSend.addEventListener('click', fromBar);
    barInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); fromBar(); } });
    send.addEventListener('click', fromPanel);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); fromPanel(); } });
  }

  function init() {
    var slot = document.getElementById('tt-slot');
    var stock = pageStock();
    if (!slot || !stock) return;
    if (document.getElementById('sold-banner-tpl')) return;          // sold / no longer listed page
    var pass = previewPass();
    // Before public launch the availability check runs only for pass holders, so ordinary visitors cause no function call.
    if (!pass && slot.getAttribute('data-tt-public') !== '1' && !PREVIEW_HOST) return;
    // Availability check: no provider call, no ledger use. Disabled or error → widget never appears.
    fetch(ENDPOINT, { method: 'GET', credentials: CREDENTIALS, headers: authHeaders(pass) }).then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.enabled === true) mount(slot, stock, pass); })
      .catch(function () { /* stay hidden */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(this);
