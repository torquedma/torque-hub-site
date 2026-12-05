'use strict';
// Torque Talk B7.2 (Chief 1 overnight Owner directive): search finds what buyers mean (weighted head words, one-way buyer
// vocabulary, model numbers, top-level categories, sort, listed types on a miss), compare_listings, and the Owner voice and
// accuracy standard in the instructions. Offline only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const publicData = require('../torque-talk/public-data.js');
const { makeHandler, instructionsFor } = require('../torque-talk/index.js');
const { TOOLS } = require('../torque-talk/provider.js');
const access = require('../torque-talk/access.js');
const { row } = require('./fixtures/torque-talk-inventory.js');

let n = 0;
const R = (stock, o) => row(Object.assign({ id: '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'), stock, trim: '', mileage: 100000, hours: null, transmission: '', dealer: 'DeBary Truck Sales' }, o));
const ROWS = [
  R('DBT-T110', { make: 'Ford', model: 'F-550 Super Duty', category: 'Trucks', subcategory: 'Service Truck', price: 30000, year: 2015 }),
  R('DBT-T210', { make: 'Ford', model: 'F550 SD', category: 'Trucks', subcategory: 'Cab & Chassis', price: 25000, year: 2017, mileage: 50000 }),
  R('DBT-T310', { make: 'Isuzu', model: 'NPR', category: 'Trucks', subcategory: 'Box Truck', price: 9000, year: 2010 }),
  R('DBT-T410', { make: 'Mack', model: 'Granite', category: 'Trucks', subcategory: 'Dump Truck', price: 60000, year: 2019 }),
  R('DBT-T510', { make: 'Mack', model: 'CXU', category: 'Trucks', subcategory: 'Day Cab Tractor', price: 28000, year: 2016 }),
  R('DBT-T610', { make: 'Kenworth', model: 'W900', category: 'Trucks', subcategory: 'Sleeper Tractor', price: 45000, year: 2014 }),
  R('HGR-L110', { make: 'Big Tex', model: '14LP', category: 'Trailers', subcategory: 'Dump Trailer', price: 9000, mileage: null }),
  R('HGR-L210', { make: 'Eager Beaver', model: '20XPT', category: 'Trailers', subcategory: 'Equipment Trailer', price: 15000, trim: 'Lowboy', mileage: null }),
  R('MAP-C110', { make: 'Caterpillar', model: 'D5', category: 'Construction', subcategory: 'Crawler Dozer', price: 40000, mileage: null, hours: 3000 }),
  R('MAP-C210', { make: 'Takeuchi', model: 'TB145', category: 'Construction', subcategory: 'Mini Excavator', price: 15000, mileage: null, hours: 6000 }),
  R('MAP-C310', { make: 'Mustang', model: 'Auger', category: 'Construction', subcategory: 'Post Hole Digger', price: 2000, mileage: null }),
  R('JOE-F110', { make: 'Kubota', model: 'L3301', category: 'Farm', subcategory: 'Tractor', price: 20000, mileage: null, hours: 400 }),
  R('JOE-F210', { make: 'Bush Hog', model: '2610', category: 'Farm', subcategory: 'Rotary Cutter', price: 5000, mileage: null }),
];
const fetchRows = async (u) => { const p = new URL(u).searchParams; const off = +p.get('offset') || 0; return { ok: true, status: 200, json: async () => ROWS.slice(off, off + (+p.get('limit'))) }; };
const CFG = { supabaseUrl: 'https://synthetic.invalid', supabasePublicKey: 'k' };
const N = { keyword: null, make: null, category: null, dealer: null, transmission: null, sort: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null, page: null };
const search = o => publicData.searchInventory(CFG, fetchRows, Object.assign({}, N, o));
const stocks = r => r.results.map(x => x.stock);

test('B72-S1 head words only break ties: "cement truck" never returns unrelated trucks; a miss returns the listed type names', async () => {
  const r = await search({ keyword: 'cement truck' });
  assert.equal(r.total_matches, 0, 'no mixer listed: nothing, not every cheap truck');
  assert.ok(Array.isArray(r.listed_types) && r.listed_types.includes('Box Truck') && r.listed_types.includes('Crawler Dozer'));
  // FQA R5 (amends B7.2): when the buyer names the kind of unit and units of that kind match, the other kind is not counted
  // ("dump truck" under $35k counted 27 dump trailers among 44 matches). Head words alone still list the kind (next line).
  assert.deepEqual(stocks(await search({ keyword: 'dump trailer' })), ['HGR-L110'], 'a dump trailer request does not count the dump truck');
  assert.equal((await search({ keyword: 'trucks' })).total_matches, 6, 'a query of only head words still lists the kind');
  assert.equal((await search({ keyword: '26 ft box truck' })).results[0].stock, 'DBT-T310', 'numbers and units only break ties');
});

test('B72-S2 one-way buyer vocabulary and model numbers', async () => {
  assert.deepEqual(stocks(await search({ keyword: 'semi' })).sort(), ['DBT-T510', 'DBT-T610']);
  assert.deepEqual(stocks(await search({ keyword: '18 wheeler' })).sort(), ['DBT-T510', 'DBT-T610']);
  assert.deepEqual(stocks(await search({ keyword: 'sleeper' })), ['DBT-T610'], 'sleeper does not widen to day cabs');
  assert.deepEqual(stocks(await search({ keyword: 'bulldozer' })), ['MAP-C110']);
  assert.deepEqual(stocks(await search({ keyword: 'lowboy trailer' })), ['HGR-L210']);
  assert.deepEqual(stocks(await search({ category: 'excavators' })), ['MAP-C210'], 'a post hole digger is not an excavator');
  assert.deepEqual(stocks(await search({ keyword: 'f550' })).sort(), ['DBT-T110', 'DBT-T210'], 'F550 finds F-550 and F550 SD');
  assert.deepEqual(stocks(await search({ keyword: 'npr' })), ['DBT-T310']);
});

test('B72-S3 top-level categories filter on the category column; type head words stay required in a category', async () => {
  assert.deepEqual(stocks(await search({ category: 'farm equipment' })).sort(), ['JOE-F110', 'JOE-F210']);
  assert.ok((await search({ category: 'trucks', price_max: 30000 })).results.every(x => /Truck|Chassis|Tractor/.test(x.type)));
  assert.deepEqual(stocks(await search({ category: 'dump trucks' })), ['DBT-T410'], 'dump trucks, not dump trailers');
});

test('B72-S4 sort: newest, lowest miles, lowest hours, price high; units missing the value go last', async () => {
  assert.equal((await search({ category: 'trucks', sort: 'newest' })).results[0].stock, 'DBT-T410');
  assert.equal((await search({ keyword: 'f550', sort: 'lowest_miles' })).results[0].stock, 'DBT-T210');
  assert.deepEqual(stocks(await search({ category: 'construction', sort: 'lowest_hours' })), ['MAP-C110', 'MAP-C210', 'MAP-C310']);
  assert.equal((await search({ category: 'trucks', sort: 'price_high' })).results[0].stock, 'DBT-T410');
  const s = TOOLS.find(t => t.name === 'search_inventory');
  assert.deepEqual(s.parameters.properties.sort.enum, ['price_low', 'price_high', 'newest', 'lowest_miles', 'lowest_hours', 'highest_gvwr', 'highest_horsepower', null]);   // B7.4 adds two
  assert.deepEqual(s.parameters.required.slice().sort(), Object.keys(s.parameters.properties).sort());
});

// ---------- compare_listings through the handler ----------
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const ENV = {
  TORQUE_TALK_ENABLED: 'true', TORQUE_TALK_MODEL: 'test-model-id', TORQUE_TALK_OPENAI_KEY: 'test-provider-key-not-real',
  TORQUE_TALK_PRICE_IN_PER_M: '0.10', TORQUE_TALK_PRICE_OUT_PER_M: '0.50',
  TORQUE_TALK_TURN_SECRET: 't'.repeat(40), TORQUE_TALK_IDENT_SECRET: 'i'.repeat(40), TORQUE_TALK_PREVIEW_SECRET: 'p'.repeat(40),
  TORQUE_TALK_LEDGER_DATABASE_URL: 'postgresql://torque_talk_ledger.synthref:not-a-real-password@pooler.invalid:6543/postgres',
  TORQUE_TALK_LEDGER_CA_CERT: fs.readFileSync(path.join(__dirname, 'fixtures/test-ca.pem'), 'utf8'),
  SUPABASE_URL: 'https://synthetic.supabase.invalid', SUPABASE_ANON_KEY: `${b64({ alg: 'HS256' })}.${b64({ role: 'anon', iss: 'supabase' })}.sig`,
};
const msg = (text, id = 'r_a') => ({ id, output: [{ type: 'message', content: [{ type: 'output_text', text }] }], status: 'completed', usage: { input_tokens: 900, output_tokens: 60 } });
const tool = (name, args, id = 'r_t') => ({ id, output: [{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'c1' }], status: 'completed', usage: { input_tokens: 800, output_tokens: 20 } });

test('B72-C1 compare_listings: up to 4 units in one tool call, grounded for prices and links; shortened descriptions; missing units reported', async () => {
  const bodies = []; const script = [tool('compare_listings', { stocks: ['DBT-T510', 'DBT-T610', 'DBT-GONE', 'dbt-t510', 'HGR-L110', 'HGR-L210'] }),
    msg('DBT-T510 is $28,000 and DBT-T610 is $45,000, $17,000 more.')];
  const big = 'x'.repeat(3000);
  const rows = ROWS.map(r => (r.stock === 'DBT-T610' ? Object.assign({}, r, { description: big }) : r));
  async function fetch(url, init = {}) {
    const u = new URL(url);
    if (u.pathname === '/rest/v1/inventory_public_detail') {
      const p = u.searchParams; const cols = p.get('select').split(','); let rs = rows.slice();
      for (const [k, v] of p.entries()) { if (['select', 'limit', 'offset', 'order'].includes(k)) continue; rs = rs.filter(r => String(r[k]) === decodeURIComponent(v.slice(v.indexOf('.') + 1))); }
      return { ok: true, status: 200, json: async () => rs.slice(0, Number(p.get('limit') || 1000)).map(r => Object.fromEntries(cols.map(c => [c, r[c]]))) };
    }
    bodies.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => script.shift() };
  }
  const ledgerPool = { async query(sql) { return { rows: [{ r: /reserve/.test(sql) ? { ok: true, reservation: '11111111-1111-4111-8111-111111111111' } : { ok: true } }] }; } };
  const h = makeHandler({ env: ENV, fetch, log: () => {}, ledgerPool });
  const res = JSON.parse((await h({ httpMethod: 'POST', headers: { origin: 'https://hub.torquedma.com', 'x-nf-client-connection-ip': '203.0.113.5', 'x-torque-talk-pass': access.mintPass('p'.repeat(40), 't', 3600000) },
    body: JSON.stringify({ stock: 'DBT-T310', message: 'Compare those semis' }) })).body);
  const out = JSON.parse(bodies[1].input.find(x => x.type === 'function_call_output').output);
  assert.deepEqual(out.units.map(u => u.stock), ['DBT-T510', 'DBT-T610', 'DBT-GONE', 'HGR-L110'], 'deduplicated, at most 4');
  assert.equal(out.units[2].status, 'not_listed');
  assert.ok(out.units[1].description.length <= 1502 && out.units[1].description.endsWith('…'));
  assert.equal(res.reply, 'DBT-T510 is $28,000 and DBT-T610 is $45,000, $17,000 more.', 'compared prices pass the price check');
  assert.deepEqual(res.links.map(l => l.stock), ['DBT-T510', 'DBT-T610']);
});

test('B72-I1 instructions: Owner voice, goal-first follow-ups, trade-offs, next steps, confirmed vs seller vs unknown, model specs labelled', () => {
  const s = instructionsFor('DBT-7992');
  assert.match(s, /blue-collar but professional, straightforward, practical and friendly/);
  assert.match(s, /No corporate jargon, no forced slang, no sales fluff, no pressure/);
  assert.match(s, /Work out what the buyer is trying to get done/);
  assert.match(s, /say what each one gives up/);
  assert.match(s, /end with a clear next step/);
  assert.match(s, /Keep three things distinct: what the listing confirms, what the seller says, and what is unknown/);
  assert.match(s, /Accuracy comes first; never sacrifice it to sound knowledgeable/);
  assert.match(s, /share it as general knowledge of that model .*make clear it comes from general model knowledge, not from this listing or a source you looked up, and tell the buyer to confirm it on this unit\. Never say a spec was researched, looked up or verified with the manufacturer\. If you are not sure, say the listing does not state it/);
  assert.match(s, /never fill in ratings or options that vary by build \(GVWR, axle ratings, body size, attachments\)/);
  assert.match(s, /compare_listings to put two to four units side by side/);
});
