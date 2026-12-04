'use strict';
// dni-atc.test.js — ATC DNI P2 offline test matrix (SITE REQUIREMENTS v1 R-10, Chief 2 Security7c ruling 2026-12-04).
// Edge: drives the REAL vehicle edge handler (netlify/edge-functions/vehicle.js) with mocked fetches for the public view and
// the runtime flag table, and the REAL vehicle.html as the static page. Browser: runs the REAL js/dni-atc.js in a vm sandbox
// with a minimal DOM, a manual clock, a mocked flag endpoint and a mocked Retreaver.js. No network, synthetic data only.
// Run: node --test netlify/functions/__tests__/dni-atc.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../../..');
const EDGE_DIR = path.join(ROOT, 'netlify/edge-functions');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'vehicle.html'), 'utf8');
const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'js/dni-atc.js'), 'utf8');
const KEY = 'synthetic0campaign0key0000000001';

// ─── Synthetic public rows (shape of inventory_public_detail) ────────────────
const BASE = {
  trim: '', photos: [{ url: 'https://example.invalid/p.jpg' }], mileage: '', engine: '', horsepower: '', hours: '', fuel: null,
  condition: 'Used', transmission: '', drivetrain: '', vin: '', buyer_intelligence: null, public_street: null, public_geo_scope: 'dealer',
  year: '2019', make: 'Ford', model: 'F-550', price: '$42,600', category: 'Trucks', subcategory: 'Crane Truck', sold: false,
  listing_state: 'live', description: 'Key Details\n- Year: 2019\n\nOverview\nSynthetic.', public_city: 'Angier', public_state: 'NC', public_zip: '27501',
};
const ATC = { dealer: 'Auto Connection 210 LLC', public_phone: '910-490-2596', cta_phone: '910-490-2596', tracking_scope: 'dealer' };
const ROWS = {
  'ATC-SYN1': Object.assign({}, BASE, ATC, { stock: 'ATC-SYN1' }),
  'ATC-SOLD': Object.assign({}, BASE, ATC, { stock: 'ATC-SOLD', sold: true, listing_state: 'sold' }),
  'ATC-GONE': Object.assign({}, BASE, ATC, { stock: 'ATC-GONE', sold: true, listing_state: 'departed' }),
  'ATC-OTHERNUM': Object.assign({}, BASE, ATC, { stock: 'ATC-OTHERNUM', cta_phone: '919-555-0100', public_phone: '919-555-0100' }),
  'ATC-NAME': Object.assign({}, BASE, ATC, { stock: 'ATC-NAME', dealer: 'Some Other Dealer' }),
  'HGR-SYN1': Object.assign({}, BASE, { stock: 'HGR-SYN1', dealer: 'HGR Trailer Sales', public_phone: '336-555-0101', cta_phone: '336-555-0101', tracking_scope: 'dealer' }),
  'DAV-SYN1': Object.assign({}, BASE, { stock: 'DAV-SYN1', dealer: 'Davenport Motors', public_phone: '336-555-0102', cta_phone: '336-555-0102', tracking_scope: 'direct' }),
  'DSE-SYN1': Object.assign({}, BASE, { stock: 'DSE-SYN1', dealer: 'Dick Smith Equipment', public_phone: '919-555-0103', cta_phone: '919-555-0103', tracking_scope: 'direct' }),
  'PPS-SYN1': Object.assign({}, BASE, { stock: 'PPS-SYN1', dealer: 'Private Party Seller', public_phone: '910-490-2596', cta_phone: '910-490-2596', tracking_scope: 'unit' }),
};
const ON = [{ dealer_key: 'ATC', enabled: true, campaign_key: KEY }];

let handlerP = null;
const loadHandler = () => (handlerP || (handlerP = import(pathToFileURL(path.join(EDGE_DIR, 'vehicle.js')).href).then((m) => m.default)));

// config: array (rows) | { status } | 'throw' | 'hang'
async function edge(stock, config) {
  const handler = await loadHandler();
  const real = global.fetch, quiet = [console.log, console.warn, console.error];
  const calls = { config: 0 };
  global.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/rest/v1/inventory_public_detail?')) {
      const s = decodeURIComponent((u.match(/[?&]stock=eq\.([^&]+)/) || [])[1] || '');
      return new Response(JSON.stringify(ROWS[s] ? [ROWS[s]] : []), { status: 200 });
    }
    if (u.includes('/rest/v1/site_dni_config?')) {
      calls.config++;
      calls.init = init;
      if (config === 'throw') throw new Error('network');
      if (config === 'hang') return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      if (config && config.status) return new Response('{}', { status: config.status });
      if (config && config.raw) return new Response(config.raw, { status: 200 });
      return new Response(JSON.stringify(config || []), { status: 200 });
    }
    throw new Error('unexpected fetch ' + u);
  };
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try {
    const req = new Request('https://hub.torquedma.com/vehicle.html?stock=' + stock, { headers: { 'user-agent': 'dni-test' } });
    const res = await handler(req, { next: async () => new Response(TEMPLATE, { status: 200, headers: { 'Content-Type': 'text/html' } }) });
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.text(), calls };
  } finally {
    global.fetch = real; [console.log, console.warn, console.error] = quiet;
  }
}
const ldTelephones = (html) => [...html.matchAll(/"telephone":"([^"]*)"/g)].map((m) => m[1]);
const metaDesc = (html) => (html.match(/<meta name="description"[^>]*content="([^"]*)"/) || [])[1];
const vdpUnit = (html) => JSON.parse(html.match(/window\.__VDP_UNIT__=(\{.*?\});window\.__VDP_DEALER_KEY__/s)[1]);

// ─── Edge cases ─────────────────────────────────────────────────────────────
test('R10-1 flag OFF (and every missing/invalid/unavailable config): no script, no config handoff, page identical to the static render', async () => {
  const off = await edge('ATC-SYN1', [{ dealer_key: 'ATC', enabled: false, campaign_key: KEY }]);
  assert.equal(off.status, 200);
  assert.doesNotMatch(off.body, /__VDP_DNI__|dni-atc\.js|routingapi/);
  const variants = {
    'no row': [], 'two rows': [ON[0], ON[0]], 'enabled "true"': [{ dealer_key: 'ATC', enabled: 'true', campaign_key: KEY }],
    'enabled 1': [{ dealer_key: 'ATC', enabled: 1, campaign_key: KEY }], 'enabled null': [{ dealer_key: 'ATC', enabled: null, campaign_key: KEY }],
    'no key': [{ dealer_key: 'ATC', enabled: true, campaign_key: null }], 'bad key': [{ dealer_key: 'ATC', enabled: true, campaign_key: 'x"<script>' }],
    'wrong dealer row': [{ dealer_key: 'HGR', enabled: true, campaign_key: KEY }], 'HTTP 500': { status: 500 }, 'HTTP 404 (no table)': { status: 404 },
    'malformed JSON': { raw: 'not json' }, 'network error': 'throw', 'timeout (800 ms)': 'hang',
  };
  for (const [name, cfg] of Object.entries(variants)) {
    const r = await edge('ATC-SYN1', cfg);
    assert.equal(r.status, 200, name);
    assert.equal(r.body, off.body, name + ': byte-identical to flag OFF');
  }
});

test('R10-2 (server half) flag ON: config handed to the page, script async; static number unchanged in JSON-LD, meta, __VDP_UNIT__', async () => {
  const off = await edge('ATC-SYN1', [{ dealer_key: 'ATC', enabled: false, campaign_key: KEY }]);
  const on = await edge('ATC-SYN1', ON);
  assert.match(on.body, /<script>window\.__VDP_DNI__=\{"v":1,"dealer":"ATC","stock":"ATC-SYN1","key":"synthetic0campaign0key0000000001","staticTel":"9104902596","flagUrl":"https:\/\/[^"]+\/rest\/v1\/site_dni_config\?dealer_key=eq\.ATC&select=enabled&limit=2","anon":"[^"]+"\};<\/script>/);
  assert.match(on.body, /<script async src="\/js\/dni-atc\.js"><\/script>\n<\/head>/);
  assert.deepEqual(ldTelephones(on.body), ldTelephones(off.body)); assert.deepEqual(ldTelephones(on.body), ['910-490-2596']);
  assert.equal(metaDesc(on.body), metaDesc(off.body)); assert.match(metaDesc(on.body), /Call 910-490-2596/);
  const u = vdpUnit(on.body); assert.equal(u.cta_phone, '910-490-2596'); assert.equal(u._dealer.cta_phone, '910-490-2596'); assert.equal(u.public_phone, '910-490-2596');
  // The ON page differs from the OFF page only by the two inserted tags.
  assert.equal(on.body.replace(/\n<script>window\.__VDP_DNI__=.*?<\/script>\n<script async src="\/js\/dni-atc\.js"><\/script>/s, ''), off.body);
  assert.equal(on.calls.init.cache, 'no-store');
});

test('R10-8 scope: other dealers, private-party, Davenport, Dick Smith, sold, departed, a changed ATC number or seller name: no flag read, no script', async () => {
  for (const s of ['HGR-SYN1', 'DAV-SYN1', 'DSE-SYN1', 'PPS-SYN1', 'ATC-SOLD', 'ATC-GONE', 'ATC-OTHERNUM', 'ATC-NAME']) {
    const r = await edge(s, ON);
    assert.equal(r.calls.config, 0, s + ': flag never read');
    assert.doesNotMatch(r.body, /__VDP_DNI__|dni-atc\.js/, s);
  }
});

test('Kill switch: read fresh on every request (no edge cache); an OFF decision is honoured on the very next request; responses are no-store', async () => {
  const a = await edge('ATC-SYN1', ON);
  const b = await edge('ATC-SYN1', [{ dealer_key: 'ATC', enabled: false, campaign_key: KEY }]);
  const c = await edge('ATC-SYN1', ON);
  assert.match(a.body, /__VDP_DNI__/); assert.doesNotMatch(b.body, /__VDP_DNI__/); assert.match(c.body, /__VDP_DNI__/);
  for (const r of [a, b, c]) { assert.equal(r.calls.config, 1); assert.match(r.cache, /no-store/); }
});

// ─── Browser sandbox ────────────────────────────────────────────────────────
function browser(opts = {}) {
  let now = 0; const timers = [];
  const setTimeout_ = (fn, ms) => { const t = { at: now + (ms || 0), fn, id: timers.length + 1 }; timers.push(t); return t.id; };
  const clearTimeout_ = (id) => { const t = timers.find((x) => x.id === id); if (t) t.fn = null; };
  const events = [], appended = [], storage = [], nav = [];
  function El(id, href, text) { this.id = id; this.attrs = { href }; this.textContent = text; this.style = {}; this.listeners = []; }
  El.prototype.getAttribute = function (k) { return this.attrs[k] === undefined ? null : this.attrs[k]; };
  El.prototype.setAttribute = function (k, v) { this.attrs[k] = String(v); };
  El.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
  El.prototype.addEventListener = function (t, f) { this.listeners.push(f); };
  El.prototype.click = function () { const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }; this.listeners.forEach((f) => f(ev)); if (!ev.defaultPrevented) nav.push(this.attrs.href); return ev; };
  const els = {
    'd-call': new El('d-call', opts.ready === false ? '#' : 'tel:9104902596', 'Call 910-490-2596'),
    'mobile-call': new El('mobile-call', opts.ready === false ? '#' : 'tel:9104902596', '📞 Call 910-490-2596'),
    'mobile-bar': new El('mobile-bar', null, ''),
  };
  els['mobile-bar'].style.display = 'flex';
  const ld = { tagName: 'SCRIPT', textContent: '{"telephone":"910-490-2596"}', getAttribute: () => null, setAttribute() {} };
  const meta = { tagName: 'META', attrs: { content: 'Call 910-490-2596 today.' }, getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const head = { appendChild: (s) => { appended.push(s); if (opts.onScript) opts.onScript(s, sb); } };
  const document = {
    getElementById: (id) => els[id] || null, head, documentElement: head, querySelectorAll: () => [ld, meta],
    visibilityState: 'visible', listeners: {}, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    createElement: (tag) => ({ tag, async: false, src: '' }),
  };
  Object.defineProperty(document, 'cookie', { get() { return ''; }, set(v) { storage.push('cookie:' + v); } });
  const mkStore = (n) => ({ setItem: (k) => storage.push(n + ':' + k), getItem: () => null, removeItem: (k) => storage.push(n + '-rm:' + k) });
  const location = { set href(v) { nav.push(v); }, get href() { return 'https://hub.torquedma.com/vehicle.html?stock=ATC-SYN1'; } };
  const flagSeq = (opts.flag || [true, true]).slice();
  const flagCalls = [];
  const fetch = (url, init) => {
    flagCalls.push({ url, init });
    const v = flagSeq.length ? flagSeq.shift() : true;
    if (v === 'hang') return new Promise(() => {});
    if (v === 'throw') return Promise.reject(new Error('net'));
    return Promise.resolve({ ok: true, json: () => Promise.resolve([{ enabled: v }]) });
  };
  const sb = {
    window: null, document, location, fetch, setTimeout: setTimeout_, clearTimeout: clearTimeout_, Date: { now: () => now }, Promise, Object, Array, String, JSON, Error,
    localStorage: mkStore('local'), sessionStorage: mkStore('session'), innerWidth: opts.width || 1280,
    gtag: (kind, name, params) => events.push({ kind, name, params }),
    __VDP_DNI__: opts.cfg === undefined ? { v: 1, dealer: 'ATC', stock: 'ATC-SYN1', key: KEY, staticTel: '9104902596', flagUrl: 'https://example.invalid/rest/v1/site_dni_config?dealer_key=eq.ATC&select=enabled&limit=2', anon: 'anon-test' } : opts.cfg,
  };
  sb.window = sb;
  sb.winListeners = {}; sb.addEventListener = (t, f) => { (sb.winListeners[t] = sb.winListeners[t] || []).push(f); };
  sb.Date = Object.assign(function () { return new Date(Date.UTC(2026, 11, 4) + now); }, { now: () => now });
  sb.Date.prototype = Date.prototype;
  vm.createContext(sb);
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      await flush();
      const due = timers.filter((t) => t.fn && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at; const f = due.fn; due.fn = null; f();
    }
    now = end; await flush();
  };
  vm.runInContext(CLIENT_SRC, sb);
  const setFlag = (...vals) => { flagSeq.length = 0; flagSeq.push(...vals); };
  const fire = (target, t, e) => ((target === 'doc' ? document.listeners : sb.winListeners)[t] || []).forEach((f) => f(e || {}));
  return { sb, els, events, appended, storage, nav, flagCalls, advance, flush, ld, meta, setFlag, fire, document };
}
// Mock Retreaver.js: installed when the module appends the script tag.
function retreaver(behaviour) {
  const log = { configure: [], requests: [], tags: [] };
  return {
    log,
    onScript(s, sb) {
      log.src = s.src;
      if (behaviour.blocked) return setImmediate(() => s.onerror && s.onerror());
      sb.Retreaver = behaviour.noApi ? {} : {
        configure: (c) => log.configure.push(c),
        Campaign: function (o) { log.campaign = o; this.request_number = (t, ok, err) => {
          log.requests.push(t);
          if (behaviour.throws) throw new Error('boom');
          const number = { get: (k) => (k === 'number' ? behaviour.number : null),
            replace_tags: (tg, cb) => { log.tags.push({ tg, beforeNav: true }); if (cb) cb(); }, add_tags: () => {},
            release: () => { log.released = (log.released || 0) + 1; } };
          log.deliver = () => ok(number);
          if (behaviour.rewrite) behaviour.rewrite();
          if (behaviour.error) return setImmediate(() => err(new Error('api')));
          if (behaviour.delay === undefined) return setImmediate(() => ok(number));
        }; },
      };
      setImmediate(() => s.onload && s.onload());
    },
  };
}
const plain = (o) => JSON.parse(JSON.stringify(o));   // sandbox objects come from another realm
const tick = () => new Promise((r) => setImmediate(r));
async function run(b, ms) { for (let i = 0; i < 6; i++) { await b.advance(0); await tick(); } if (ms) await b.advance(ms); for (let i = 0; i < 6; i++) { await tick(); await b.advance(0); } }
const names = (b) => b.events.map((e) => e.name);

test('R10-1 (browser half) flag OFF at the browser re-check: Retreaver.js never requested, no lease, static number, nothing logged', async () => {
  const r = retreaver({ number: '+19195550142' });
  const b = browser({ flag: [false], onScript: r.onScript });
  await run(b, 6000);
  assert.equal(b.appended.length, 0); assert.equal(r.log.requests.length, 0);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:9104902596'); assert.deepEqual(b.events, []);
  // An unavailable flag endpoint is OFF too.
  for (const f of ['throw', 'hang']) { const b2 = browser({ flag: [f], onScript: r.onScript }); await run(b2, 6000); assert.equal(b2.appended.length, 0, f); }
});

test('R10-2 flag ON and a valid lease within 4 s: both CTAs swapped (text + tel:), tags sent without system_target_id, configured https', async () => {
  const r = retreaver({ number: '+19195550142' });
  const b = browser({ onScript: r.onScript });
  await run(b, 100);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:+19195550142'); assert.equal(b.els['d-call'].textContent, 'Call 919-555-0142');
  assert.equal(b.els['mobile-call'].getAttribute('href'), 'tel:+19195550142'); assert.equal(b.els['mobile-call'].textContent, '📞 Call 919-555-0142');
  assert.deepEqual(plain(r.log.requests[0]), { th_stock: 'ATC-SYN1', th_dealer: 'ATC', th_cta: 'dealer_card', th_page: 'vdp' });
  assert.ok(!('system_target_id' in r.log.requests[0]));
  assert.deepEqual(plain(r.log.configure), [{ host: 'api.routingapi.com', prefix: 'https' }]); assert.deepEqual(plain(r.log.campaign), { campaign_key: KEY });
  assert.deepEqual(names(b), ['dni_lease']);
});

test('R10-3 callback timeout: static kept, dni_fallback(timeout) once; a late callback is ignored (no retry, no swap)', async () => {
  const r = retreaver({ number: '+19195550142', delay: true });
  const b = browser({ onScript: r.onScript });
  await run(b, 3999);
  assert.deepEqual(names(b), []);
  await run(b, 2);
  assert.deepEqual(b.events.map((e) => [e.name, e.params.reason]), [['dni_fallback', 'timeout']]);
  r.log.deliver(); await run(b, 3000);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:9104902596'); assert.equal(r.log.requests.length, 1); assert.deepEqual(names(b), ['dni_fallback']);
});

test('R10-4 script blocked or erroring: static kept, dni_fallback(blocked | error)', async () => {
  const cases = [[{ blocked: true }, 'blocked'], [{ noApi: true }, 'error'], [{ throws: true, number: '+19195550142' }, 'error'], [{ error: true }, 'error']];
  for (const [beh, reason] of cases) {
    const r = retreaver(beh); const b = browser({ onScript: r.onScript });
    await run(b, 5000);
    assert.deepEqual(b.events.map((e) => [e.name, e.params.reason]), [['dni_fallback', reason]], JSON.stringify(beh));
    assert.equal(b.els['mobile-call'].getAttribute('href'), 'tel:9104902596');
  }
});

test('R10-5 empty, missing or malformed Number: static kept, dni_fallback(no_number)', async () => {
  for (const n of ['', null, '12345', '+4420712345678', '+10005550142', 'not a number']) {
    const r = retreaver({ number: n }); const b = browser({ onScript: r.onScript });
    await run(b, 5000);
    assert.deepEqual(b.events.map((e) => [e.name, e.params.reason]), [['dni_fallback', 'no_number']], String(n));
    assert.equal(b.els['d-call'].getAttribute('href'), 'tel:9104902596');
  }
});

test('R10-6 tap on a swapped CTA re-stamps th_stock (and th_cta) on the Number before handing off to tel:', async () => {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ onScript: r.onScript });
  await run(b, 100);
  const before = b.flagCalls.length;
  const ev = b.els['mobile-call'].click();
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(b.nav, [], 'nothing dialled before the fresh flag validation');
  await run(b, 0);
  assert.equal(b.flagCalls.length, before + 1, 'F2: one fresh flag read per tap'); assert.equal(b.flagCalls[before].init.cache, 'no-store');
  assert.deepEqual(plain(r.log.tags.map((x) => x.tg)), [{ th_stock: 'ATC-SYN1', th_dealer: 'ATC', th_cta: 'mobile_sticky', th_page: 'vdp' }]);
  assert.deepEqual(b.nav, ['tel:+19195550142'], 'tel: handed off after the re-stamp callback, exactly once');
  await run(b, 1000); assert.equal(b.nav.length, 1);
});

test('R10-7 dni_lease carries stock, last four digits and a timestamp only — never a full Number', async () => {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ onScript: r.onScript });
  await run(b, 100);
  const e = b.events.find((x) => x.name === 'dni_lease');
  assert.deepEqual(Object.keys(e.params).sort(), ['lease_ts', 'number_last4', 'send_to', 'stock']);
  assert.equal(e.params.number_last4, '0142'); assert.equal(e.params.stock, 'ATC-SYN1');
  assert.doesNotMatch(JSON.stringify(b.events), /5550142|919555|9195550142/);
});

test('R10-9 nothing persists across page loads: the module writes no cookie or storage; a new page starts static and leases afresh', async () => {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ onScript: r.onScript });
  await run(b, 100); b.els['d-call'].click(); await run(b, 1000);
  assert.deepEqual(b.storage, []);
  const r2 = retreaver({ number: '+19195550199', delay: true }); const b2 = browser({ onScript: r2.onScript });
  await run(b2, 100);
  assert.equal(b2.els['d-call'].getAttribute('href'), 'tel:9104902596', 'a fresh page shows the static number until its own lease');
});

test('R10-10 every Retreaver URL is https (script and API prefix); the flag URL handed by the edge is https', async () => {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ onScript: r.onScript });
  await run(b, 100);
  assert.match(r.log.src, /^https:\/\//); assert.equal(r.log.configure[0].prefix, 'https');
  assert.doesNotMatch(CLIENT_SRC, /http:\/\//); assert.doesNotMatch(CLIENT_SRC, /location\.protocol/);
  const on = await edge('ATC-SYN1', ON); assert.match(on.body, /"flagUrl":"https:\/\//);
});

test('Flag turned OFF between the lease and the swap: no swap and no dni_lease (the kill switch beats a lease in flight)', async () => {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ flag: [true, false], onScript: r.onScript });
  await run(b, 5000);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:9104902596'); assert.deepEqual(names(b), []);
});

test('Guards: no config, a malformed config, or no static CTA on the page (retired identity) -> the module does nothing', async () => {
  for (const cfg of [null, { v: 2 }, { v: 1, stock: 'ATC-SYN1', key: KEY, flagUrl: 'https://x', staticTel: 'abc' }]) {
    const r = retreaver({ number: '+19195550142' }); const b = browser({ cfg, onScript: r.onScript });
    await run(b, 6000); assert.equal(b.flagCalls.length, 0); assert.equal(b.appended.length, 0);
  }
  const r = retreaver({ number: '+19195550142' }); const b = browser({ ready: false, onScript: r.onScript });
  await run(b, 6000); assert.equal(b.flagCalls.length, 0); assert.equal(b.appended.length, 0); assert.deepEqual(b.events, []);
});

test('Retreaver.js rewriting structured data or meta (findAndReplaceDOMText) is undone: JSON-LD and meta keep the static number', async () => {
  let b;
  const r = retreaver({ number: '+19195550142', rewrite: () => { b.ld.textContent = '{"telephone":"919-555-0142"}'; b.meta.attrs.content = 'Call 919-555-0142 today.'; } });
  b = browser({ onScript: r.onScript });
  await run(b, 100);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:+19195550142', 'visible CTA swapped');
  assert.equal(b.ld.textContent, '{"telephone":"910-490-2596"}'); assert.equal(b.meta.attrs.content, 'Call 910-490-2596 today.');
  // Also after a fallback (no swap): restored at the guard timer.
  let b2;
  const r2 = retreaver({ number: '', rewrite: () => { b2.ld.textContent = 'x'; } });
  b2 = browser({ onScript: r2.onScript });
  await run(b2, 7000);
  assert.equal(b2.ld.textContent, '{"telephone":"910-490-2596"}');
});

// ─── F2 — already-open page (Chief 2 F2 / Chief 1 final focused amend, 2026-12-04) ───
async function leased() {
  const r = retreaver({ number: '+19195550142' }); const b = browser({ onScript: r.onScript });
  await run(b, 100);
  assert.equal(b.els['d-call'].getAttribute('href'), 'tel:+19195550142');
  return { r, b };
}
const STATIC = { 'd-call': ['tel:9104902596', 'Call 910-490-2596'], 'mobile-call': ['tel:9104902596', '📞 Call 910-490-2596'] };
function assertStatic(b, msg) {
  for (const [id, [href, text]] of Object.entries(STATIC)) {
    assert.equal(b.els[id].getAttribute('href'), href, msg + ' ' + id); assert.equal(b.els[id].textContent, text, msg + ' ' + id);
    assert.equal(b.els[id].getAttribute('data-dni'), null, msg + ' ' + id);
  }
}

test('F2-1 flag OFF on the tap of a leased CTA: no tracked call; static number restored on both CTAs; this tap dials the static number', async () => {
  const { r, b } = await leased();
  b.setFlag(false);
  const ev = b.els['d-call'].click();
  assert.equal(ev.defaultPrevented, true);
  await run(b, 0);
  assert.deepEqual(b.nav, ['tel:9104902596'], 'the buyer still gets through, on the static number');
  assert.equal(r.log.tags.length, 0, 'no re-stamp: the leased Number is never handed a call');
  assert.equal(r.log.released, 1, 'Number released');
  assertStatic(b, 'restored');
  assert.deepEqual(b.events.map((e) => [e.name, e.params.reason || null]), [['dni_lease', null], ['dni_fallback', 'flag_off']]);
});

test('F2-2 validation that fails (error) or does not answer within 1,500 ms is treated as OFF: static call, static CTAs', async () => {
  for (const f of ['throw', 'hang']) {
    const { r, b } = await leased();
    b.setFlag(f);
    b.els['mobile-call'].click();
    await run(b, f === 'hang' ? 1499 : 0);
    if (f === 'hang') { assert.deepEqual(b.nav, [], 'still waiting at 1,499 ms'); await run(b, 2); }
    assert.deepEqual(b.nav, ['tel:9104902596'], f); assertStatic(b, f); assert.equal(r.log.tags.length, 0, f);
  }
});

test('F2-3 after a shutdown nothing re-swaps: later taps are plain static calls, a late lease callback is ignored, no further flag reads', async () => {
  const { r, b } = await leased();
  b.setFlag(false); b.els['d-call'].click(); await run(b, 0);
  b.setFlag(true, true, true);
  const reads = b.flagCalls.length;
  r.log.deliver(); await run(b, 5000);                       // the Number's callback fires again (e.g. Retreaver re-delivery)
  const ev = b.els['mobile-call'].click(); await run(b, 1000);
  assert.equal(ev.defaultPrevented, false, 'static CTA: the browser dials it normally');
  assert.deepEqual(b.nav, ['tel:9104902596', 'tel:9104902596']);
  assertStatic(b, 'still static'); assert.equal(b.flagCalls.length, reads, 'no flag reads, no leases after shutdown');
  assert.equal(r.log.requests.length, 1, 'no second lease request');
});

test('F2-4 flag still ON at the tap: the tracked call proceeds exactly as before (fresh validation, re-stamp, leased tel:)', async () => {
  const { r, b } = await leased();
  b.setFlag(true);
  b.els['d-call'].click(); await run(b, 0);
  assert.deepEqual(b.nav, ['tel:+19195550142']); assert.equal(r.log.tags.length, 1); assert.equal(r.log.released, undefined);
});

test('F2-5 an open page that becomes visible again or returns from the history cache re-validates; OFF restores the static number without a tap', async () => {
  { const { r, b } = await leased();
    b.setFlag(false); b.document.visibilityState = 'visible'; b.fire('doc', 'visibilitychange'); await run(b, 0);
    assertStatic(b, 'visibility'); assert.equal(r.log.released, 1); assert.deepEqual(b.nav, []); }
  { const { b } = await leased();
    b.setFlag(false); b.fire('win', 'pageshow', { persisted: true }); await run(b, 0); assertStatic(b, 'pageshow'); }
  { const { b } = await leased();
    b.setFlag(true); b.fire('doc', 'visibilitychange'); await run(b, 0);
    assert.equal(b.els['d-call'].getAttribute('href'), 'tel:+19195550142', 'ON: leased number stays'); }
});
