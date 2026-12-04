/* js/dni-atc.js — ATC DNI P2 browser module (Chief 2 Security7c ruling ACCEPT QUALIFIED, 2026-12-04; SITE REQUIREMENTS v1).
 *
 * Loaded ONLY when the vehicle edge function injected window.__VDP_DNI__ (live ATC VDP, runtime flag ON). It never
 * touches JSON-LD, meta tags, __VDP_UNIT__ or any stored field: the static number stays authoritative and is what the
 * page shows unless every condition below holds. It writes no cookie and no local/session storage of its own; the
 * leased Number lives in memory for this page only (storage set by Retreaver.js itself is characterised separately).
 *
 *  1. Re-read the runtime flag (no-store). Not exactly enabled === true -> stop: no script, no lease, no swap.
 *  2. Load Retreaver.js asynchronously over https only.
 *  3. Request one Number with tags th_stock, th_dealer, th_cta, th_page (never system_target_id).
 *  4. Swap the visible call CTAs (text + tel:) only if a well-formed US Number arrives within 4,000 ms AND the flag is
 *     still ON when it arrives; otherwise keep the static number, do not retry, and log dni_fallback once.
 *  5. On a tap of a swapped CTA (F2, Chief 2/Chief 1 amend 2026-12-04): re-read the flag FRESH first. Only an explicit
 *     enabled === true lets the tracked call start (th_stock / th_cta re-stamped, then tel: to the leased Number).
 *     OFF, an error or a timeout (1,500 ms) shuts DNI down on this page: the static dealer number is restored on both
 *     CTAs, the Number is released, no lease or swap can happen again on this page, and THIS tap dials the static
 *     number — so the buyer's call always goes through. The flag is also re-read when an open page becomes visible
 *     again or is restored from the browser's history cache; OFF there restores the static number the same way.
 *  6. GA4: dni_lease { stock, number_last4, lease_ts } and dni_fallback { stock, reason } — never a full number.
 *  7. Retreaver.js v0.2.27 can itself rewrite phone text and tel: links in the page when a number carries
 *     replacement_numbers. The structured data (JSON-LD) and meta tags are snapshotted before the script loads and
 *     restored if anything changed them, so the static number stays authoritative there whatever the script does.
 *
 * Retreaver.js storage (characterised 2026-12-04 from v0.2.27 source, for the disclosure): session cookies
 * "CallPixels-vid" (visitor id) and "CallPixels-ou" (first page URL); no local or session storage; it reads Google
 * Analytics cookies and sends page URL and tag data to the Retreaver API. This module adds no storage of its own.
 */
(function () {
  'use strict';
  var SCRIPT_URL = 'https://dist.routingapi.com/jsapi/v1/retreaver.min.js';
  var API_HOST = 'api.routingapi.com';
  var LEASE_TIMEOUT_MS = 4000;
  var FLAG_TIMEOUT_MS = 2000;
  var CTA_WAIT_MS = 5000;
  var RESTAMP_WAIT_MS = 700;
  var TAP_FLAG_TIMEOUT_MS = 1500;   // F2: fresh flag validation on every tap of a leased CTA
  var GA4_ID = 'G-X9LG1DZKDP';
  var CTA_IDS = { 'd-call': 'dealer_card', 'mobile-call': 'mobile_sticky' };

  var C = window.__VDP_DNI__;
  if (!C || C.v !== 1 || !C.key || !C.stock || !C.flagUrl || !/^\d{10}$/.test(String(C.staticTel || ''))) return;
  if (window.__DNI_STARTED__) return;
  window.__DNI_STARTED__ = true;

  var done = false;       // the lease attempt has finished (swapped or fell back); later callbacks are ignored
  var fellBack = false;
  var state = { number: null, shutdown: false, originals: [] };

  function ga(name, params) {
    try { if (typeof window.gtag === 'function') window.gtag('event', name, Object.assign({ send_to: GA4_ID }, params)); } catch (e) { /* never break the page */ }
  }
  function fallback(reason) {
    if (done || fellBack) return;
    fellBack = true; done = true;
    ga('dni_fallback', { stock: C.stock, reason: reason });
  }
  function usDigits(v) {
    var d = String(v == null ? '' : v).replace(/\D/g, '');
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : null;
  }
  function fmt(d) { return d.slice(0, 3) + '-' + d.slice(3, 6) + '-' + d.slice(6); }
  function staticCtas() {
    var out = [];
    Object.keys(CTA_IDS).forEach(function (id) {
      var el = document.getElementById(id);
      if (el && String(el.getAttribute('href') || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '') === C.staticTel) out.push(el);
    });
    return out;
  }
  function visibleCta() {
    var m = document.getElementById('mobile-bar');
    return m && m.style && m.style.display === 'flex' && window.innerWidth && window.innerWidth < 900 ? 'mobile_sticky' : 'dealer_card';
  }
  // Structured data and meta snapshot (see 7.)
  var guarded = [];
  function snapshot() {
    try {
      var nodes = document.querySelectorAll ? document.querySelectorAll('script[type="application/ld+json"], meta[name="description"], meta[property^="og:"], meta[name^="twitter:"]') : [];
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        guarded.push({ n: n, text: n.tagName === 'SCRIPT' ? n.textContent : null, content: n.tagName === 'META' ? n.getAttribute('content') : null });
      }
    } catch (e) { /* nothing to guard */ }
  }
  function restore() {
    guarded.forEach(function (g) {
      try {
        if (g.text !== null && g.n.textContent !== g.text) g.n.textContent = g.text;
        if (g.content !== null && g.n.getAttribute('content') !== g.content) g.n.setAttribute('content', g.content);
      } catch (e) { /* keep going */ }
    });
  }

  function tags(cta) { return { th_stock: C.stock, th_dealer: C.dealer, th_cta: cta, th_page: 'vdp' }; }

  function flagOn() { return flagOnWithin(FLAG_TIMEOUT_MS); }
  function flagOnWithin(ms) {
    return new Promise(function (resolve) {
      var finished = false;
      var t = setTimeout(function () { if (!finished) { finished = true; resolve(false); } }, ms);
      try {
        fetch(C.flagUrl, { cache: 'no-store', headers: { apikey: C.anon, Authorization: 'Bearer ' + C.anon } })
          .then(function (r) { return r && r.ok ? r.json() : null; })
          .then(function (rows) { if (!finished) { finished = true; clearTimeout(t); resolve(Array.isArray(rows) && rows.length === 1 && rows[0] && rows[0].enabled === true); } })
          .catch(function () { if (!finished) { finished = true; clearTimeout(t); resolve(false); } });
      } catch (e) { finished = true; clearTimeout(t); resolve(false); }
    });
  }

  // The page's own render() sets the static tel: on both CTAs; wait for that before doing anything.
  function ctasReady() {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function poll() {
        if (staticCtas().length) return resolve(true);
        if (Date.now() - start > CTA_WAIT_MS) return resolve(false);
        setTimeout(poll, 100);
      })();
    });
  }

  function loadScript() {
    return new Promise(function (resolve, reject) {
      if (window.Retreaver) return resolve();
      var s = document.createElement('script');
      s.async = true; s.src = SCRIPT_URL;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('blocked')); };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  // F2: shut DNI down on this page for good. Static CTAs back, Number released, no further lease or swap.
  function shutdown(reason) {
    if (state.shutdown) return;
    state.shutdown = true; done = true;
    state.originals.forEach(function (o) {
      try { o.el.setAttribute('href', o.href); o.el.textContent = o.text; if (o.el.removeAttribute) o.el.removeAttribute('data-dni'); } catch (e) { /* keep going */ }
    });
    var n = state.number; state.number = null;
    try { if (n && typeof n.release === 'function') n.release(); } catch (e) { /* static number already restored */ }
    restore();
    ga('dni_fallback', { stock: C.stock, reason: reason });
  }
  function staticHref() { return 'tel:' + C.staticTel; }

  function guardTap(el, cta) {
    el.addEventListener('click', function (ev) {
      var href = el.getAttribute('href') || '';
      if (href.slice(0, 4) !== 'tel:' || el.getAttribute('data-dni') !== '1') return;   // static CTA: normal call
      ev.preventDefault();
      var number = state.number;
      if (state.shutdown || !number) { window.location.href = staticHref(); return; }
      var handed = false;
      function handOff(to) { if (handed) return; handed = true; window.location.href = to; }
      flagOnWithin(TAP_FLAG_TIMEOUT_MS).then(function (on) {
        if (!on || state.shutdown || state.number !== number) {   // OFF, unknown or shut down meanwhile: static call
          shutdown('flag_off');
          return handOff(staticHref());
        }
        setTimeout(function () { handOff(href); }, RESTAMP_WAIT_MS);
        try {
          var t = tags(cta);
          if (typeof number.replace_tags === 'function') number.replace_tags(t, function () { handOff(href); });
          else if (typeof number.add_tags === 'function') number.add_tags(t, function () { handOff(href); });
          else handOff(href);
        } catch (e) { handOff(href); }
      });
    });
  }

  // F2: an open page that becomes visible again, or comes back from the history cache, re-validates the flag.
  function revalidate() {
    if (!state.number || state.shutdown) return;
    flagOnWithin(TAP_FLAG_TIMEOUT_MS).then(function (on) { if (!on) shutdown('flag_off'); });
  }
  try {
    if (document.addEventListener) document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') revalidate(); });
    if (window.addEventListener) window.addEventListener('pageshow', function (e) { if (e && e.persisted) revalidate(); });
  } catch (e) { /* no listeners: the tap check still applies */ }

  function swap(number, d) {
    if (state.shutdown) return false;                // F2: never re-swap after a shutdown
    var els = staticCtas();
    if (!els.length) return false;
    els.forEach(function (el) {
      var cta = CTA_IDS[el.id];
      state.originals.push({ el: el, href: el.getAttribute('href'), text: el.textContent });
      el.setAttribute('href', 'tel:+1' + d);
      var text = String(el.textContent || '');
      var stat = fmt(C.staticTel);
      if (text.indexOf(stat) >= 0) el.textContent = text.split(stat).join(fmt(d));
      el.setAttribute('data-dni', '1');
      guardTap(el, cta);
    });
    state.number = number;
    return true;
  }

  function lease() {
    var timer = setTimeout(function () { fallback('timeout'); }, LEASE_TIMEOUT_MS);
    try {
      window.Retreaver.configure({ host: API_HOST, prefix: 'https' });
      var campaign = new window.Retreaver.Campaign({ campaign_key: C.key });
      campaign.request_number(tags(visibleCta()), function (number) {
        if (done || state.shutdown) return;         // late callback after the timeout or a shutdown: keep the static number
        clearTimeout(timer);
        var d = usDigits(number && typeof number.get === 'function' ? number.get('number') : null);
        if (!d) return fallback('no_number');
        flagOn().then(function (on) {
          if (done || state.shutdown) return;
          if (!on) { done = true; state.shutdown = true; return; }   // flag OFF meanwhile: no swap, no lease logged, never again
          if (!swap(number, d)) return fallback('error');
          done = true;
          restore();
          ga('dni_lease', { stock: C.stock, number_last4: d.slice(-4), lease_ts: new Date().toISOString() });
        });
      }, function () { clearTimeout(timer); fallback('error'); });
    } catch (e) { clearTimeout(timer); fallback('error'); }
  }

  ctasReady().then(function (ready) {
    if (!ready) return;                            // no static CTA on the page (e.g. retired identity): nothing to do
    return flagOn().then(function (on) {
      if (!on) return;                             // OFF: no script, no lease, no swap
      snapshot();
      setTimeout(restore, LEASE_TIMEOUT_MS + FLAG_TIMEOUT_MS + 500);   // also after a fallback or a late rewrite
      return loadScript().then(function () {
        if (!window.Retreaver || typeof window.Retreaver.Campaign !== 'function') return fallback('error');
        lease();
      }, function () { fallback('blocked'); });
    });
  });
})();
