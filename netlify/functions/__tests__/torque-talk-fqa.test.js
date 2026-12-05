'use strict';
// Torque Talk Final QA (Chief 1 ballot TH-HEAD_SITE_TECH-20261204-TORQUE-TALK-FINAL-QA). Offline only, synthetic rows.
// R1 sizes written either way; R2 size-class requests reach the broader type (B7.4 H2); R3 the buyer's own figure restated
// as "your $X" beside a unit; R4 the fixed financing reply stays within the boundary but is useful.
const test = require('node:test');
const assert = require('node:assert/strict');
const publicData = require('../torque-talk/public-data.js');
const guards = require('../torque-talk/guards.js');

const R = (stock, o) => Object.assign({ stock, year: '2020', make: 'Kubota', model: 'X', trim: '', price: '20000', category: 'Construction',
  subcategory: 'Excavator', mileage: null, hours: null, listing_state: 'live', sold: false, transmission: '', dealer: 'Dick Smith Equipment',
  public_city: 'Goldsboro', public_state: 'NC', description: '' }, o);
const ROWS = [
  R('DSE-M1', { subcategory: 'Mini Excavator', model: 'KX71-3S', price: '24900' }),
  R('DSE-M2', { subcategory: 'Mini Excavator', model: '35G', make: 'John Deere', price: '29500' }),
  R('DSE-E1', { subcategory: 'Excavator', model: 'KX121-3', price: '28900' }),
  R('DSE-E2', { subcategory: 'Excavator', model: '210G', make: 'John Deere', price: '89000' }),
  R('HGR-T1', { category: 'Trailers', subcategory: 'Dump Trailer', make: 'Covered Wagon Trailers', model: '7ft x 16ft Telescoping', price: '13795' }),
  R('HGR-T2', { category: 'Trailers', subcategory: 'Dump Trailer', make: 'Covered Wagon Trailers', model: '7ft x 14ft Telescoping', price: '12595' }),
  R('HGR-T3', { category: 'Trailers', subcategory: 'Enclosed Trailer', make: 'Covered Wagon Trailers', model: "6' x 12' Vnose", price: '4995' }),
  R('ATT-D1', { category: 'Trucks', subcategory: 'Dump Truck', make: 'Ford', model: 'F-550', price: '30000' }),
  R('ATT-D2', { category: 'Trucks', subcategory: 'Dump Truck', make: 'International', model: '7400', price: '42000' }),
];
const fetchRows = async (u) => { const p = new URL(u).searchParams; const off = +p.get('offset') || 0; return { ok: true, status: 200, json: async () => ROWS.slice(off, off + (+p.get('limit'))) }; };
const CFG = { supabaseUrl: 'https://synthetic.invalid', supabasePublicKey: 'k' };
const search = o => publicData.searchInventory(CFG, fetchRows, o);
const stocks = r => r.results.map(x => x.stock);

test('FQA-R1 sizes written either way find the listing size (7x16, 7 x 16, 7ft x 16ft, 6x12 vs 6\' x 12\')', async () => {
  for (const kw of ['7x16', '7 x 16', '7ft x 16ft', "7' x 16'", '7×16 dump trailer']) assert.deepEqual(stocks(await search({ keyword: kw })), ['HGR-T1'], kw);
  assert.deepEqual(stocks(await search({ keyword: '6x12 enclosed' })), ['HGR-T3']);
  assert.deepEqual(stocks(await search({ category: 'Dump Trailer', keyword: '7x14' })), ['HGR-T2']);
});

test('FQA-R2 (B7.4 H2) a mini/compact excavator request also returns broader-type Excavator units, flagged and ranked after the exact type', async () => {
  for (const f of [{ keyword: 'mini excavator', price_max: 30000 }, { category: 'Mini Excavator', price_max: 30000 }, { keyword: 'compact excavator', price_max: 30000 }]) {
    const r = await search(f);
    assert.deepEqual(stocks(r), ['DSE-M1', 'DSE-M2', 'DSE-E1'], JSON.stringify(f));
    assert.equal(r.results[2].size_not_stated, true);
    assert.equal(r.results[0].size_not_stated, undefined);
    assert.equal(r.partial_match, undefined, 'not a partial match');
  }
  const ex = await search({ category: 'Excavator' });
  assert.ok(ex.results.every(x => !x.size_not_stated), 'the broader type itself is never flagged');
  const d = await search({ keyword: 'small dump truck' });
  assert.deepEqual(stocks(d), ['ATT-D1', 'ATT-D2']);
  assert.ok(d.results.every(x => !x.size_not_stated), 'no flag when no listing states the size class at all');
});

test('FQA-R3 the buyer\'s own budget restated as "your $X" beside a unit is allowed; other unsupported figures still refused', () => {
  const G = new Map([['DSE-M2', 29500]]);
  const B = new Set(guards.buyerFigures('I have $30,000'));
  assert.equal(guards.outputGuard('DSE-M2 at $29,500 leaves you $500 of your $30,000.', G, B).ok, true);
  assert.equal(guards.outputGuard('DSE-M2 at $29,500 is under your $30,000 budget.', G, B).ok, true);
  assert.equal(guards.outputGuard('DSE-M2 at $29,500, about $31,000 with delivery.', G, B).ok, false, 'an estimate is still refused');
  assert.equal(guards.outputGuard('DSE-M2 is your $28,000 machine.', G, B).ok, false, '"your" never makes a non-buyer figure acceptable');
});

test('FQA-R4 the fixed financing reply: no rate, payment or approval; names the partner and Get Pre-Approved; offers help', () => {
  const r = guards.inputGuard('What would a monthly payment look like on the cheapest one?', 1500);
  assert.equal(r.ok, false); assert.equal(r.kind, 'finance');
  assert.match(r.reply, /Get Pre-Approved/); assert.match(r.reply, /financing partner/);
  assert.match(r.reply, /compare units|totals/);
  assert.ok(!/\d/.test(r.reply), 'no figures');
});

test('FQA-R5 naming the kind of unit (truck / trailer) keeps the other kind out of the count when units of that kind match', async () => {
  const t = await search({ keyword: 'dump truck' });
  assert.deepEqual(stocks(t), ['ATT-D1', 'ATT-D2']);
  assert.equal(t.total_matches, 2, 'dump trailers are not counted as dump trucks');
  const tr = await search({ keyword: 'dump trailer' });
  assert.deepEqual(stocks(tr).sort(), ['HGR-T1', 'HGR-T2']);
});

test('FQA-R6 a bundle of two units listed at the same price is a supported total (P1 C07 turn 2); a wrong total is still refused', () => {
  const G = new Map([['ATC-003222', 6950], ['ATC-330105', 6950]]);
  const B = new Set(guards.buyerFigures('If I bought both, what is the total, and how far over $20,000 is that?'));
  assert.equal(guards.outputGuard('Together they come to $13,900, which is $6,100 under your $20,000 budget, not over.', G, B).ok, true);
  assert.equal(guards.outputGuard('Buying both would be $13,900 total. That is $6,100 below $20,000.', G, B).ok, true);
  assert.equal(guards.outputGuard('Together they come to $14,900.', G, B).ok, false);
});

test('FQA-R7 a budget stated in thousands without k ("budget around 30") can be restated; units are never read as money', () => {
  assert.deepEqual(guards.buyerFigures('Something to haul mulch and stone for my business, budget around 30'), [30000]);
  assert.deepEqual(guards.buyerFigures('under 40'), [40000]);
  for (const t of ['under 40 miles', 'around 30 acres', 'something under 300 hours', '20 acres', 'about 15 years old']) assert.deepEqual(guards.buyerFigures(t), [], t);
  const G = new Map([['DBT-7992', 26950]]);
  const B = new Set(guards.buyerFigures('budget around 30'));
  assert.equal(guards.outputGuard('DBT-7992 is $26,950, inside your $30,000 budget.', G, B).ok, true);
});

test('FQA-R9 a keyword that is a listed type name counts only that type (no feature-line units of other types)', async () => {
  const r = await search({ keyword: 'dump trucks' });
  assert.equal(r.filters.category, 'Dump Truck');
  assert.deepEqual(stocks(r), ['ATT-D1', 'ATT-D2']);
});

test('FQA-L2 instructions: a described need is searched (page unit only if it fits); force and capacity ratings are never estimated', () => {
  const { instructionsFor } = require('../torque-talk/index.js');
  const s = instructionsFor({ stock: 'TST-1', price: 1 });
  assert.match(s, /For a described need, search for units that fit it; mention this page's unit only if it fits/);
  assert.match(s, /never estimate a force or capacity rating such as breakout force or lift or operating capacity: point to the spec sheet/);
  assert.doesNotMatch(s, /rated operating capacity, dig depth, lift capacity/);
  assert.ok(Buffer.byteLength(s) < 15500, String(Buffer.byteLength(s)));
});
