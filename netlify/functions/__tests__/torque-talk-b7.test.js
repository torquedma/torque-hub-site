'use strict';
// Torque Talk B7 (Chief 1 / Owner GO 2026-12-03): Knowledge Library integration, inventory search by seller and pages, seller
// knowledge, financing education, clickable verified listing links, realistic limits. Offline: synthetic rows, mocked
// PostgREST, ledger and OpenAI. No network, no keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeHandler, instructionsFor } = require('../torque-talk/index.js');
const { loadConfig, turnReserveUsd, perCallWorstUsd } = require('../torque-talk/config.js');
const publicData = require('../torque-talk/public-data.js');
const knowledge = require('../torque-talk/knowledge.js');
const access = require('../torque-talk/access.js');
const { inputGuard, outputGuard, REPLIES } = require('../torque-talk/guards.js');
const { TOOLS } = require('../torque-talk/provider.js');
const { build } = require('../../../tools/build-torque-talk-knowledge.js');
const { row } = require('./fixtures/torque-talk-inventory.js');

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const ANON_JWT = `${b64({ alg: 'HS256' })}.${b64({ role: 'anon', iss: 'supabase' })}.synthetic-signature`;
const ORIGIN = 'https://hub.torquedma.com';
const PASS = access.mintPass('p'.repeat(40), 'tester-1', 3600 * 1000);
const ENV = {
  TORQUE_TALK_ENABLED: 'true', TORQUE_TALK_MODEL: 'test-model-id', TORQUE_TALK_OPENAI_KEY: 'test-provider-key-not-real',
  TORQUE_TALK_PRICE_IN_PER_M: '0.10', TORQUE_TALK_PRICE_OUT_PER_M: '0.50',
  TORQUE_TALK_TURN_SECRET: 't'.repeat(40), TORQUE_TALK_IDENT_SECRET: 'i'.repeat(40), TORQUE_TALK_PREVIEW_SECRET: 'p'.repeat(40),
  TORQUE_TALK_LEDGER_DATABASE_URL: 'postgresql://torque_talk_ledger.synthref:not-a-real-password@pooler.invalid:6543/postgres',
  TORQUE_TALK_LEDGER_CA_CERT: fs.readFileSync(path.join(__dirname, 'fixtures/test-ca.pem'), 'utf8'),
  SUPABASE_URL: 'https://synthetic.supabase.invalid', SUPABASE_ANON_KEY: ANON_JWT,
};

// Synthetic marketplace with real seller prefixes (DBT DeBary, HGR, JOE) so seller search and profiles are exercised.
let n = 0;
const R = (stock, o) => row(Object.assign({ id: '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'), stock }, o));
const ROWS = [
  R('DBT-7992', { year: 2019, make: 'Isuzu', model: 'NRR', trim: '', category: 'Trucks', subcategory: 'Cab & Chassis', price: 26950, mileage: 91117, dealer: 'DeBary Truck Sales', cta_phone: '407-993-2364', public_phone: '407-993-2364', public_city: 'Sanford', public_state: 'FL' }),
  ...Array.from({ length: 7 }, (_, i) => R('DBT-BX' + (100 + i), { year: 2015 + i, make: i % 2 ? 'Isuzu' : 'Hino', model: 'NPR', trim: 'Box', category: 'Trucks', subcategory: 'Box Truck', price: 30000 + i * 1000, mileage: 100000 - i * 1000, dealer: 'DeBary Truck Sales', cta_phone: '407-993-2364', public_city: 'Sanford', public_state: 'FL' })),
  R('HGR-CH200', { year: 2024, make: 'Big Tex', model: '70CH', trim: '', category: 'Trailers', subcategory: 'Car Hauler Trailer', price: 7995, mileage: null, dealer: "HGR's Truck and Trailer", cta_phone: '910-661-0868', public_city: 'Hope Mills', public_state: 'NC' }),
  R('JOE-T300', { year: 2018, make: 'John Deere', model: '5075E', trim: '', category: 'Farm', subcategory: 'Tractor', price: 38500, mileage: null, hours: 1200, dealer: "Joe's Tractor Sales", cta_phone: '336-850-8271', public_city: 'Thomasville', public_state: 'NC' }),
  R('MPX-GT1096', { year: 1997, make: 'Chevrolet', model: 'W4', trim: '', category: 'Trucks', subcategory: 'Flatbed Truck', price: 8500, mileage: 273358, dealer: 'Impex Heavy Metal', cta_phone: '336-715-8704', public_city: 'Greensboro', public_state: 'NC' }),
];

function world(opts = {}) {
  const calls = { rest: [], provider: [], bodies: [] };
  const script = (opts.provider || []).slice();
  const ledgerPool = { async query(sql) {
    if (/torque_talk\.reserve\(/.test(sql)) return { rows: [{ r: { ok: true, reservation: '11111111-1111-4111-8111-111111111111' } }] };
    if (/torque_talk\.settle\(/.test(sql)) return { rows: [{ r: { ok: true } }] };
    throw new Error('unexpected ledger SQL');
  } };
  async function fetch(url, init = {}) {
    const u = new URL(url);
    if (u.pathname === '/rest/v1/inventory_public_detail') {
      calls.rest.push(u.search);
      const p = u.searchParams; const cols = p.get('select').split(',');
      if (!cols.every(c => publicData.PUBLIC_CONTRACT.includes(c))) return resp(401, {});
      let rows = ROWS.slice();
      for (const [k, v] of p.entries()) {
        if (['select', 'limit', 'offset', 'order'].includes(k)) continue;
        const val = decodeURIComponent(v.slice(v.indexOf('.') + 1));
        rows = rows.filter(r => String(r[k]) === val);
      }
      rows = rows.slice(Number(p.get('offset') || 0), Number(p.get('offset') || 0) + Number(p.get('limit') || 1000)).map(r => Object.fromEntries(cols.map(c => [c, r[c]])));
      return resp(200, rows);
    }
    if (url === 'https://api.openai.com/v1/responses') {
      calls.provider.push(url); calls.bodies.push(JSON.parse(init.body));
      const next = script.shift();
      return resp(200, next || msg('No scripted reply.'));
    }
    throw new Error('unexpected fetch ' + url);
  }
  const logs = [];
  const handler = makeHandler({ env: Object.assign({}, ENV, opts.env || {}), fetch, log: s => logs.push(s), ledgerPool });
  return { handler, calls, logs, last: () => JSON.parse(logs[logs.length - 1]) };
}
function resp(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }
function msg(text, id = 'resp_a') { return { id, output: [{ type: 'message', content: [{ type: 'output_text', text }] }], status: 'completed', usage: { input_tokens: 900, output_tokens: 60 } }; }
function tool(name, args, id = 'resp_t', cid = 'call_1') { return { id, output: [{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: cid }], status: 'completed', usage: { input_tokens: 800, output_tokens: 20 } }; }
const S = o => Object.assign({ keyword: null, make: null, category: null, dealer: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null, page: null }, o);
const ev = body => ({ httpMethod: 'POST', headers: { origin: ORIGIN, 'x-nf-client-connection-ip': '203.0.113.9', 'x-torque-talk-pass': PASS }, body: JSON.stringify(body) });
const J = r => JSON.parse(r.body || '{}');
const toolOut = (w, i) => JSON.parse(w.calls.bodies[i].input.find(x => x.type === 'function_call_output').output);

// ---------- K: Knowledge Library ----------
test('B7-K1 knowledge data is exactly the build of the approved PUBLIC-SAFE files; HOLD finance claims and lender names excluded', () => {
  const committed = JSON.parse(fs.readFileSync(path.join(__dirname, '../torque-talk/knowledge-data.json'), 'utf8'));
  assert.deepEqual(committed, build(), 'run: node tools/build-torque-talk-knowledge.js');
  const dir = path.join(__dirname, '../../../knowledge/torque-talk');
  const files = fs.readdirSync(dir);
  assert.deepEqual(files.sort(), ['PUB-BUSINESS-IQ-01-WHAT-TORQUE-HUB-IS.md', 'PUB-BUYER-IQ-01-HOW-WE-DESCRIBE-A-UNIT.md', 'PUB-DEALER-IQ-02-SELLER-PROFILES.md',
    'PUB-EDITORIAL-IQ-01-LISTING-VOICE.md', 'PUB-FINANCE-IQ-01-CONNECTOR-EDUCATION-HOLD.md', 'PUB-INDUSTRY-IQ-01-CATEGORY-BUYING-GUIDES.md']);
  for (const f of files) assert.match(fs.readFileSync(path.join(dir, f), 'utf8').split('\n')[0], /TIER: PUBLIC-SAFE/, f);
  for (const s of committed.generated_from) assert.equal(s.sha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, s.file))).digest('hex'));
  const all = JSON.stringify(committed);
  for (const banned of ['H.I.L', 'Twaddle', 'L001', 'L002', 'Wheelhouse', 'All credit situations considered', 'startups alike', 'INT-']) assert.ok(!all.includes(banned), banned);
  assert.equal(committed.guides.length, 29); assert.equal(committed.sellers.length, 15);
  for (const s of committed.sellers) assert.deepEqual(Object.keys(s).sort(), ['about', 'hours', 'location', 'name', 'prefix'], 'no phone carried from the dated file');
  assert.ok(!fs.existsSync(path.join(__dirname, '../torque-talk/knowledge')), 'library sources live outside the function folder');
});

test('B7-K2 instructions carry the approved standards (Business, Finance education, Buyer IQ, Editorial) and the tool guidance', () => {
  const s = instructionsFor('DBT-7992');
  assert.match(s, /Torque Hub connects buyers with a financing partner\. Torque Hub is not a lender and does not originate financing\./);
  assert.match(s, /What lenders commonly look at: time in business, credit, down payment, and the unit's age and miles/);
  assert.match(s, /Transportation: Torque Hub can connect buyers with transport partners on a referral basis/);
  assert.match(s, /Vehicle Network has handled thousands of commercial truck and equipment inquiries since 2016/);
  assert.match(s, /Off-road equipment such as tractors and implements usually sells on a bill of sale/);
  assert.match(s, /Licensing \(CDL\)/); assert.match(s, /A VIN never contains the letter O/);
  assert.match(s, /get_seller returns a seller's approved profile/); assert.match(s, /get_buying_guide returns Torque Hub's category guide/);
  assert.match(s, /search_inventory for anything about what is available \(by need or use, type or subtype, make or model, seller, budget, year, miles, transmission; sort by price, newest, lowest miles or hours, highest GVWR or highest horsepower; page 2, 3 for more\)/);   // B7.4 sorts
  assert.doesNotMatch(s, /avoid the words worth, value and appraisal/, 'B7: vocabulary restriction removed');
  assert.ok(Buffer.byteLength(s) < 15500, String(Buffer.byteLength(s)));   // B7.4: 14,000 → 15,500 (+1,471 bytes)
});

test('B7-K3 buying guides map live inventory types; uncovered types say so (never extended)', () => {
  for (const [q, want] of [['Dump Truck', 'Dump Truck'], ['Box Truck', 'Box Truck'], ['Refrigerated Truck', 'Box Truck'], ['Cab & Chassis', 'Cab & Chassis'],
    ['Car Hauler Trailer', 'Car Hauler Trailer'], ['Enclosed Trailer', 'Enclosed (Cargo) Trailer'], ['Tractor', 'Agricultural Tractor'], ['skid steers', 'Skid Steer'],
    ['Truck Body', 'Truck Body'], ['Utility Trailer', 'Utility Trailer'], ['Flatbed Truck', 'Flatbed Truck'], ['mini excavator', 'Mini Excavator']]) {
    const g = knowledge.buyingGuide(q);
    assert.equal(g.status, 'ok', q); assert.ok(g.guides[0].type.startsWith(want), q + ' → ' + g.guides[0].type);
    assert.match(g.across_every_category, /Four questions recur almost everywhere/);
  }
  assert.equal(knowledge.buyingGuide('Forklift').guides.length, 2);
  for (const q of ['Yard Spotter', 'Dry Van Trailer', 'Golf Cart', '']) assert.equal(knowledge.buyingGuide(q).status, 'not_covered', q);
});

test('B7-K4 seller lookup by name, word, prefix or stock; unknown seller lists the real ones', () => {
  for (const [q, want] of [['DeBary', 'DeBary Truck Sales'], ['HGR', "HGR's Truck and Trailer Sales"], ["joe's", "Joe's Tractor Sales"], ['MPX', 'Impex Heavy Metal'],
    ['DBT-7992', 'DeBary Truck Sales'], ['trailer source', 'The Trailer Source, Inc.'], ['Mid Atlantic', 'Mid-Atlantic Power & Equipment'], ['Fat Daddys', "Fat Daddy's Truck Sales"]])
    assert.equal(knowledge.sellerProfile(q).name, want, q);
  const miss = knowledge.sellerProfile('Peterbilt of Charlotte');
  assert.equal(miss.status, 'not_found'); assert.equal(miss.sellers.length, 15);
});

// ---------- S: search ----------
test('B7-S1 search by seller, subtype, make alias; pages of 5 with has_more; results carry seller and type', async () => {
  const cfg = loadConfig(ENV).cfg;
  const run = filters => publicData.searchInventory(cfg, (u, i) => localFetch(u, i), S(filters));
  function localFetch(url) { const u = new URL(url); const p = u.searchParams; const cols = p.get('select').split(',');
    let rows = ROWS.filter(r => r.listing_state === 'live'); rows = rows.slice(Number(p.get('offset') || 0), Number(p.get('offset') || 0) + Number(p.get('limit')));
    return resp(200, rows.map(r => Object.fromEntries(cols.map(c => [c, r[c]])))); }
  const p1 = await run({ dealer: 'DeBary', category: 'Box Truck' });
  assert.equal(p1.total_matches, 7); assert.equal(p1.shown, 5); assert.equal(p1.has_more, true); assert.equal(p1.page, 1);
  assert.ok(p1.results.every(r => r.seller === 'DeBary Truck Sales' && r.type === 'Box Truck'));
  const p2 = await run({ dealer: 'DBT', category: 'Box Truck', page: 2 });
  assert.equal(p2.shown, 2); assert.equal(p2.has_more, false);
  assert.deepEqual([...p1.results, ...p2.results].map(r => r.stock).sort(), ROWS.filter(r => /^DBT-BX/.test(r.stock)).map(r => r.stock).sort(), 'no unit repeated or skipped across pages');
  assert.equal((await run({ make: 'chevy' })).results[0].stock, 'MPX-GT1096');
  assert.equal((await run({ make: 'deere' })).results[0].stock, 'JOE-T300');
  assert.equal((await run({ dealer: 'Nonexistent Motors' })).note, 'dealer_not_found');
  assert.equal((await run({ category: 'Car Hauler Trailer' })).results[0].seller, "HGR's Truck and Trailer");
});

test('B7-S2 get_seller and get_buying_guide tools run inside the normal loop (same reservation, tool cap, output checks)', async () => {
  const w = world({ provider: [tool('get_seller', { name: 'DeBary' }, 'r1', 'c1'), tool('get_buying_guide', { category: 'Box Truck' }, 'r2', 'c2'),
    msg('DeBary Truck Sales in Sanford, FL has 8 units listed; most are box trucks. Their Torque Hub line is 407-993-2364.', 'r3')] });
  const r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'Tell me about DeBary and what to check on a box truck' })));
  const seller = toolOut(w, 1);
  assert.equal(seller.name, 'DeBary Truck Sales'); assert.equal(seller.live.live_units, 8); assert.equal(seller.live.torque_hub_phone, '407-993-2364');
  assert.deepEqual(seller.live.top_types[0], { name: 'Box Truck', count: 7 }); assert.equal(seller.live.lowest_price, 26950);
  const guide = toolOut(w, 2);
  assert.equal(guide.status, 'ok'); assert.match(guide.guides[0].type, /^Box Truck/);
  assert.equal(r.turns.length, 2, 'delivered'); assert.match(r.reply, /407-993-2364/);
  assert.equal(w.last().tools, 2);
});

// ---------- P: phone allow-list ----------
test('B7-P1 a phone number in a reply must be a live Torque Hub buyer line; any other number is refused (non-revisable)', async () => {
  let w = world({ provider: [msg('Call the seller at 407-993-2364.')] });
  let r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'What is their number?' })));
  assert.equal(r.reply, 'Call the seller at 407-993-2364.');
  w = world({ provider: [msg('Call 919-555-0199 to buy it.'), msg('never')] });
  r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'What is their number?' })));
  assert.equal(r.reply, REPLIES.fallback); assert.equal(w.calls.provider.length, 1, 'no revision for a contact check'); assert.equal(w.last().reason, 'output_phone');
  w = world({ provider: [msg('The listing describes a 16 ft body.')] });
  await w.handler(ev({ stock: 'DBT-7992', message: 'Body length?' }));
  assert.equal(w.calls.rest.length, 1, 'live phone lines are read only when a reply contains a phone number');
  assert.equal(inputGuard('Call me at 919-555-0100', 1500).kind, 'contact', 'buyer contact details still never accepted');
});

// ---------- F: financing education ----------
test('B7-F1 financing questions reach Torque Talk; quote/approval requests keep the fixed reply; claims are refused', async () => {
  for (const q of ['Do you offer financing?', 'How does financing work here?', 'Who is the lender?', 'What do lenders look at?', 'Can I finance a used tractor?'])
    assert.equal(inputGuard(q, 1500).ok, true, q);
  for (const q of ['What would my monthly payment be?', 'What are your interest rates?', 'Can I get financing with bad credit?', 'Will I get approved?', 'Do I qualify?', 'What APR?'])
    assert.equal(inputGuard(q, 1500).reply, REPLIES.finance, q);
  const edu = 'Torque Hub connects buyers with a financing partner; it is not a lender. Lenders commonly look at time in business, credit, down payment, and the unit\'s age and miles. Use the Get Pre-Approved button on this page to send the unit details.';
  const w = world({ provider: [msg(edu)] });
  assert.equal(J(await w.handler(ev({ stock: 'DBT-7992', message: 'How does financing work?' }))).reply, edu);
  for (const bad of ['You will get approved easily.', 'Expect around 7.9% APR.', 'Our lenders compete for you.', 'All credit situations considered.'])
    assert.equal(outputGuard(bad, new Map()).why, 'finance_claim', bad);
});

// ---------- L: links ----------
test('B7-L1 clickable links: only stock numbers in a delivered reply that were verified live this turn; never on a refused or fallback reply', async () => {
  let w = world({ provider: [tool('search_inventory', S({ dealer: 'DeBary', category: 'Box Truck' })), msg('- DBT-BX100 2015 Hino NPR box, $30,000\n- DBT-BX101 2016 Isuzu NPR box, $31,000\nAlso compare DBT-7992.')] });
  let r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'Box trucks at DeBary?' })));
  assert.deepEqual(r.links, [{ stock: 'DBT-BX100', path: '/vehicle.html?stock=DBT-BX100' }, { stock: 'DBT-BX101', path: '/vehicle.html?stock=DBT-BX101' }, { stock: 'DBT-7992', path: '/vehicle.html?stock=DBT-7992' }]);
  assert.ok(!r.reply.includes('http') && !r.reply.includes('/vehicle'), 'the model writes no URL; links travel separately');
  w = world({ provider: [msg('Try DBT-NOPE1, a great unit.'), msg('Try DBT-NOPE1 again.')] });
  r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'Anything else?' })));
  assert.equal(r.reply, REPLIES.fallback); assert.equal(r.links, undefined);
  w = world();
  r = J(await w.handler(ev({ stock: 'DBT-7992', message: 'What would my monthly payment be?' })));
  assert.equal(r.reply, REPLIES.finance); assert.equal(r.links, undefined);
});

test('B7-W1 widget renders exactly the supplied verified links as same-site <a> elements; never from reply text or a bad path', () => {
  const { formatReply } = require('../../../js/torque-talk-widget.js');   // loaded without a DOM: exports only, no mount
  const doc = fakeDocument();
  global.document = doc;
  try {
    const frag = formatReply('- DBT-BX100 box truck\nSee DBT-7992 and HGR-EVIL1. Visit http://evil.example', [
      { stock: 'DBT-BX100', path: '/vehicle.html?stock=DBT-BX100' }, { stock: 'DBT-7992', path: '/vehicle.html?stock=DBT-7992' },
      { stock: 'HGR-EVIL1', path: 'javascript:alert(1)' }, { stock: 'HGR-EVIL2', path: 'https://evil.example/x' }]);
    const links = doc.created.filter(e => e.tag === 'a');
    assert.deepEqual(links.map(a => [a.textContent, a.href, a.target, a.rel]), [['DBT-BX100', '/vehicle.html?stock=DBT-BX100', '_blank', 'noopener'],
      ['DBT-7992', '/vehicle.html?stock=DBT-7992', '_blank', 'noopener']]);
    assert.ok(frag.children.length >= 2);
    const none = (doc.created.length = 0, formatReply('DBT-7992 is listed.', undefined), doc.created.filter(e => e.tag === 'a'));
    assert.equal(none.length, 0, 'no links without server-verified entries');
  } finally { delete global.document; }
  const src = fs.readFileSync(path.join(__dirname, '../../../js/torque-talk-widget.js'), 'utf8');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.ok(src.includes('var LINK_PATH_RE = /^\\/vehicle\\.html\\?stock=[A-Za-z0-9-]{3,24}$/;'), 'fixed same-site link shape');
});
function fakeDocument() {
  const created = [];
  const el = tag => { const e = { tag, children: [], textContent: '', appendChild(c) { this.children.push(c); return c; } }; created.push(e); return e; };
  return { created, createElement: el, createDocumentFragment: () => el('#frag'), createTextNode: t => ({ tag: '#text', textContent: t }) };
}

// ---------- C: capacity and money ----------
test('B7-C1 defaults: 32,000 input, 4 tool calls, 6,000 output → $0.0062 per call, $0.031 per turn (under the $0.05 ledger maximum)', () => {
  const c = loadConfig(ENV).cfg;
  assert.equal(c.maxInputTokens, 32000); assert.equal(c.maxToolCalls, 4); assert.equal(c.maxOutputTokens, 6000);
  assert.ok(Math.abs(perCallWorstUsd(c) - 0.0062) < 1e-12); assert.equal(turnReserveUsd(c), 0.031); assert.ok(turnReserveUsd(c) <= 0.05);
  assert.deepEqual(TOOLS.map(t => t.name), ['get_listing', 'search_inventory', 'compare_listings', 'get_seller', 'get_buying_guide']);
  assert.equal(outputGuard('x'.repeat(1600), new Map()).ok, true); assert.equal(outputGuard('x'.repeat(1601), new Map()).why, 'length');
});

test('B7-C2 widget pinned (B7 amendment: verified listing links)', () => {
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '../../../js/torque-talk-widget.js'))).digest('hex');
  assert.equal(sha, WIDGET_SHA256);
});
const WIDGET_SHA256 = '76fb2c12565adb54307801c9aa301c4577833796224db58811c3fd3a6b35c4f5';
