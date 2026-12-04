'use strict';
// Torque Talk B2, offline tests (synthetic data, mocked PostgREST; no network, no keys).
// Covers: buyer-use → body-type search concepts (Chief 1 option A), budget/limits preserved, plain body keywords unchanged,
// instructions (3–5 recommendations with reasons, honest when few), tool guidance, and widget 1.3 card styling / safe rendering.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { instructionsFor } = require('../torque-talk/index.js');
const { loadConfig } = require('../torque-talk/config.js');
const publicData = require('../torque-talk/public-data.js');
const { TOOLS } = require('../torque-talk/provider.js');
const { row } = require('./fixtures/torque-talk-inventory.js');

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const ENV = {
  TORQUE_TALK_ENABLED: 'true', TORQUE_TALK_MODEL: 'test-model-id', TORQUE_TALK_OPENAI_KEY: 'test-provider-key-not-real',
  TORQUE_TALK_PRICE_IN_PER_M: '0.10', TORQUE_TALK_PRICE_OUT_PER_M: '0.50',
  TORQUE_TALK_TURN_SECRET: 't'.repeat(40), TORQUE_TALK_IDENT_SECRET: 'i'.repeat(40), TORQUE_TALK_PREVIEW_SECRET: 'p'.repeat(40),
  TORQUE_TALK_LEDGER_DATABASE_URL: 'postgresql://torque_talk_ledger.synthref:not-a-real-password@pooler.invalid:6543/postgres',
  TORQUE_TALK_LEDGER_CA_CERT: fs.readFileSync(path.join(__dirname, 'fixtures/test-ca.pem'), 'utf8'),
  SUPABASE_URL: 'https://synthetic.supabase.invalid', SUPABASE_ANON_KEY: `${b64({ alg: 'HS256' })}.${b64({ role: 'anon', iss: 'supabase' })}.synthetic-signature`,
};
const CFG = loadConfig(ENV).cfg;
const NULLS = { keyword: null, make: null, category: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null };

function restFetch(rows) {
  return async (url) => {
    const p = new URL(url).searchParams;
    const cols = p.get('select').split(',');
    const off = Number(p.get('offset') || 0), lim = Number(p.get('limit') || 1000);
    const out = rows.filter(r => r.listing_state === 'live').sort((a, b) => String(a.stock).localeCompare(String(b.stock)) || String(a.id).localeCompare(String(b.id)));
    return { ok: true, status: 200, json: async () => out.slice(off, off + lim).map(r => Object.fromEntries(cols.map(c => [c, r[c]]))) };
  };
}
let n = 0;
const u = (stock, category, subcategory, price, extra) => row(Object.assign({ id: 'b2-' + String(++n).padStart(4, '0'), stock, category, subcategory, price,
  trim: null, make: 'Isuzu', model: 'NPR' }, extra || {}));

// Shapes taken from the live category/subcategory census (2026-12-02); prices synthetic.
const MARKET = [
  u('LT-1', 'Trucks', 'Landscape Truck', '18895'),
  u('DT-1', 'Trucks', 'Dump Truck', '$10,500'),
  u('DT-2', 'Trucks', 'Dump Truck', '14500'),
  u('FB-1', 'Trucks', 'Flatbed Truck', '$9,500'),
  u('BX-1', 'Trucks', 'Box Truck', '$21,000'),
  u('DC-1', 'Trucks', 'Day Cab Tractor', '$8,000'),
  u('BK-1', 'Trucks', 'Bucket Truck', '$34,900'),
  u('RF-1', 'Trucks', 'Refrigerated Truck', '$7,000'),
  u('ZT-1', 'Landscape', 'Zero Turn Mower', '$4,000', { make: 'Toro', model: 'Z' }),
  u('ET-1', 'Trailers', 'Equipment Trailer', '$6,500', { make: 'Big Tex', model: '14ET' }),
  u('CH-1', 'Trailers', 'Car Hauler Trailer', '$3,900', { make: 'Big Tex', model: '70CH' }),
  u('CP-1', 'Trailers', 'Chip Trailer', '$12,000', { make: 'Fontaine', model: 'Chip' }),
  u('FT-1', 'Trailers', 'Flatbed Trailer', '$11,000', { make: 'Utility', model: 'FS' }),
];
const search = f => publicData.searchInventory(CFG, restFetch(MARKET), Object.assign({}, NULLS, f));
const stocks = r => r.results.map(x => x.stock);

test('B2-C1 a buyer use is one concept of suitable body words; plain words stay literal', () => {
  const c = publicData.keywordConcepts('landscaping');
  assert.equal(c.length, 1);
  assert.deepEqual([...c[0]].sort(), ['box', 'dump', 'flatbed', 'landscape', 'stake']);
  // B7.1: a listed type word is one concept with its same-meaning buyer words (generalized terminology).
  assert.deepEqual(publicData.keywordConcepts('dump').map(s => [...s].sort()), [['dump', 'dumper', 'tipper']]);
  assert.deepEqual([...publicData.keywordConcepts('tree service')[0]].sort(), ['bucket', 'chip', 'chipper', 'dump']);
  const eh = publicData.keywordConcepts('equipment hauling');
  assert.equal(eh.length, 1);
  assert.ok(eh[0].has('equipment') && eh[0].has('lowboy') && eh[0].has('flatbed'));
  assert.equal(publicData.keywordConcepts('landscape landscaper mulch').length, 1, 'one use counted once');
});

test('B2-C2 "starter landscape trucks": dump, flatbed, box and landscape trucks found (not only the Landscape Truck), trucks rank above mowers', async () => {
  const r = await search({ keyword: 'starter landscape trucks' });
  assert.deepEqual(stocks(r), ['FB-1', 'DT-1', 'DT-2', 'LT-1', 'BX-1'], 'trucks matching use + "trucks" first, then lowest price');
  // B7.2: head words such as "trucks" only break ties; a unit must match the buyer's specific need (here the landscape use).
  assert.equal(r.total_matches, 7, 'the use matches the landscape bodies and the mower; "trucks" alone no longer pulls in every truck');
  for (const s of ['DC-1', 'BK-1', 'RF-1', 'ET-1']) assert.ok(!stocks(r).includes(s), s + ' is not a landscape body');
});

test('B2-C3 Q3 regression shape: keyword "landscape" with category Trucks returns several suitable trucks, not one', async () => {
  const r = await search({ keyword: 'landscape', category: 'Trucks' });
  assert.equal(r.total_matches, 5);
  assert.deepEqual(stocks(r), ['FB-1', 'DT-1', 'DT-2', 'LT-1', 'BX-1']);
});

test('B2-C4 stated limits are preserved: budget filters still apply to expanded uses', async () => {
  const r = await search({ keyword: 'landscaping', category: 'Trucks', price_max: 15000 });
  assert.deepEqual(stocks(r), ['FB-1', 'DT-1', 'DT-2']);
  assert.equal(r.filters.price_max, 15000);
});

test('B2-C5 tree service and equipment hauling map to their bodies; "car hauler" is not treated as equipment hauling', async () => {
  assert.deepEqual(stocks(await search({ keyword: 'tree service' })).sort(), ['BK-1', 'CP-1', 'DT-1', 'DT-2'].sort());
  assert.deepEqual(stocks(await search({ keyword: 'equipment hauling' })).sort(), ['ET-1', 'FB-1', 'FT-1'].sort());
  assert.deepEqual(stocks(await search({ keyword: 'car hauler' })), ['CH-1']);
});

test('B2-C6 plain body keywords unchanged (dump → dump bodies only, lowest price first)', async () => {
  assert.deepEqual(stocks(await search({ keyword: 'dump' })), ['DT-1', 'DT-2']);
});

test('B2-I1 instructions: 3–5 suitable recommendations with reasons, honesty when few, suitability limited to facts', () => {
  const s = instructionsFor('TST-1001');
  assert.match(s, /Usually show three to five, each with stock number, year, make, model, type, price and one reason tied to their need/);
  assert.match(s, /Say how many more match when there are more, and offer to show them/);
  assert.match(s, /If nothing fits, say so and suggest how to widen the search/);
  assert.match(s, /comes only from its listing or a tool result/);
  assert.doesNotMatch(s, /up to 3 matching/);
  const d = TOOLS.find(t => t.name === 'search_inventory').description;
  assert.match(d, /a use is expanded to suitable body types/);
  assert.doesNotMatch(d, /bucket, landscape, reefer/, 'landscape is no longer offered as a body keyword');
});

test('B2-W1 widget 1.3: Walkaround-card panel styling, card-style reply formatting built without HTML strings', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../../js/torque-talk-widget.js'), 'utf8');
  assert.match(src, /release 1\.3/);
  assert.match(src, /#tt-panel\{[^}]*background:var\(--wa-card-bg,#FAFBFC\)/);
  assert.match(src, /#tt-panel\{[^}]*border:2px solid var\(--wa-blue,#2563A8\)/);
  assert.match(src, /#tt-title\{[^}]*color:var\(--wa-blue,#2563A8\)/);
  assert.match(src, /function formatReply/);
  assert.match(src, /createElement\('strong'\)/);
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  // Approved input bar unchanged (dark bar, orange brand, faded placeholder).
  assert.match(src, /#tt-bar\{display:flex;align-items:center;gap:10px;margin-top:12px;max-width:640px;min-height:48px;padding:4px 6px 4px 14px;' \+\n\s+'background:#0f1626;/);
  assert.match(src, /#tt-brand\{[^}]*color:#f97316/);
  assert.match(src, /::placeholder,#tt-input::placeholder\{color:#64748b/);
});
