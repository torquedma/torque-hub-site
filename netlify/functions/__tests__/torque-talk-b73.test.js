'use strict';
// Torque Talk B7.3 (Chief 1 STOP ruling, extended acceptance 2026-12-04): D5 feature discovery from Key Details, D1 highway vs
// farm tractor taxonomy and honest zero results, D4 numeric humility, buyer figures in "grand", mixed finance classification.
// Offline only.
const test = require('node:test');
const assert = require('node:assert/strict');
const publicData = require('../torque-talk/public-data.js');
const { instructionsFor } = require('../torque-talk/index.js');
const { inputGuard, buyerFigures } = require('../torque-talk/guards.js');

const KD = lines => 'Key Details\n' + lines.map(l => '- ' + l).join('\n') + '\n\nOverview\nNo loader is mentioned here on purpose.';
const R = (stock, o) => Object.assign({ stock, year: '2015', make: 'Kubota', model: 'L3901', trim: '', price: '12000', category: 'Farm',
  subcategory: 'Tractor', mileage: null, hours: '900', listing_state: 'live', sold: false, transmission: '', dealer: 'Joe\'s Tractor Sales',
  public_city: 'Thomasville', public_state: 'NC', description: KD(['Stock #: ' + stock]) }, o);
const ROWS = [
  R('JOE-L1', { trim: 'with Loader' }),                                                     // loader in the trim
  R('JOE-L2', { description: KD(['Loader: Kubota LA211 with bucket', 'Drivetrain: 4WD']) }),    // loader only in Key Details
  R('JOE-L3', { price: '18000', description: KD(['Loader: Front Loader']) }),                  // over budget
  R('JOE-N1', { description: KD(['Loader: None', 'Rear PTO: 540 RPM']) }),                     // explicitly no loader
  R('JOE-N2', { description: KD(['Loader: Can be added at extra cost']) }),                    // optional, not installed
  R('JOE-N3', { description: KD(['Removed From: Kubota loader tractor']) }),                   // parts fitment, not a feature
  R('MPX-D1', { make: 'Freightliner', model: 'Cascadia', category: 'Trucks', subcategory: 'Day Cab Tractor', price: '14000', mileage: '300000',
    transmission: 'Automatic', description: KD(['Cab Equipment: Cold A/C, Power Windows']) }),
  R('MPX-D2', { make: 'Volvo', model: 'VNL', category: 'Trucks', subcategory: 'Day Cab Tractor', price: '22000', mileage: '400000', transmission: '' }),
  R('DBT-B1', { make: 'Isuzu', model: 'NPR', category: 'Trucks', subcategory: 'Box Truck', price: '30000', mileage: '90000',
    description: KD(['Liftgate: 2,000 lb Waltco Railgate', 'Body: 16 ft Supreme Refrigerated Box']) }),
  R('ATC-K1', { make: 'Ford', model: 'F-750', category: 'Trucks', subcategory: 'Bucket Truck', price: '35000', mileage: '120000' }),
];
const fetchRows = async (u) => { const p = new URL(u).searchParams; const off = +p.get('offset') || 0;
  assert.match(p.get('select'), /description/, 'search reads the description (for Key Details lines only)');
  return { ok: true, status: 200, json: async () => ROWS.slice(off, off + (+p.get('limit'))) }; };
const CFG = { supabaseUrl: 'https://synthetic.invalid', supabasePublicKey: 'k' };
const N = { keyword: null, make: null, category: null, dealer: null, transmission: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null, page: null };
const search = o => publicData.searchInventory(CFG, fetchRows, Object.assign({}, N, o));
const stocks = r => r.results.map(x => x.stock).sort();

test('B73-D5 installed equipment in Key Details is found; absent, optional and parts-fitment lines never are', async () => {
  const r = await search({ keyword: 'tractor with front loader', price_max: 15000 });
  assert.deepEqual(stocks(r), ['JOE-L1', 'JOE-L2'], 'trim and Key Details loaders; not None, add-on, fitment or over budget');
  assert.equal(r.total_matches, 2);
  assert.equal(r.results.find(x => x.stock === 'JOE-L2').matched_feature, 'Loader: Kubota LA211 with bucket', 'evidence line returned');
  assert.equal(r.results.find(x => x.stock === 'JOE-L1').matched_feature, undefined, 'type match carries no feature line');
  assert.match(r.search_scope, /installed equipment lines of each listing's Key Details/);
  const f = publicData.keyDetailFeatures(KD(['Thumb: None', 'Loader: Not included', 'Liftgate: Can be added', 'Prewire: Wired and braced for future air conditioning', 'Rear PTO: 540 RPM', 'VIN: 1ABC', 'Condition: Runs']));
  assert.deepEqual(f.map(x => x.text), ['Rear PTO: 540 RPM']);
  assert.deepEqual(publicData.keyDetailFeatures('No key details here'), []);
});

test('B73-D5 combined requirements count only units meeting all of them; head words still decide the kind of unit', async () => {
  const lift = await search({ keyword: 'box truck with liftgate' });
  assert.deepEqual(stocks(lift), ['DBT-B1']); assert.equal(lift.partial_match, undefined);
  const bucket = await search({ keyword: 'bucket truck' });
  assert.deepEqual(stocks(bucket), ['ATC-K1'], 'a loader bucket on a tractor is not a bucket truck');
  const reefer = await search({ keyword: 'refrigerated truck' });
  assert.deepEqual(stocks(reefer), ['DBT-B1'], 'a refrigerated body is found; "Cold A/C" in a cab never matches');
  const partial = await search({ keyword: 'excavator with thumb' });
  assert.equal(partial.total_matches, 0, 'nothing here is an excavator or has a thumb');
});

test('B73-D1 highway vs farm tractor: context decides; bare "tractor" reports both kinds; honest zero at any price', async () => {
  const semi = await search({ keyword: 'semi tractor', transmission: 'automatic' });
  assert.deepEqual(stocks(semi), ['MPX-D1']); assert.equal(semi.tractor_sense, 'highway');
  assert.equal(semi.transmission_not_stated, 1, 'only the unstated day cab, never farm tractors');
  const farm = await search({ keyword: 'tractor for hay and pasture' });
  assert.ok(farm.results.every(x => x.type === 'Tractor')); assert.equal(farm.tractor_sense, 'farm');
  const bare = await search({ keyword: 'tractor' });
  assert.deepEqual(bare.tractor_kinds, { highway: 2, farm_or_lawn: 6 });
  const sleeper = await search({ keyword: 'sleeper', price_max: 15000 });
  assert.equal(sleeper.total_matches, 0); assert.equal(sleeper.matches_without_price_year_mileage_limits, 0, 'none at any price');
  const box = await search({ keyword: 'box truck', price_max: 20000 });
  assert.equal(box.total_matches, 0); assert.equal(box.matches_without_price_year_mileage_limits, 1, 'one exists above the budget');
});

test('B73 instructions: feature evidence, honest counts, tractor ambiguity, no budget suggestion for nonexistent units, numeric humility', () => {
  const s = instructionsFor('X-1');
  assert.match(s, /a unit found that way carries matched_feature, so say its Key Details list it/);
  assert.match(s, /If partial_match is set, say no listing meets every requirement/);
  assert.match(s, /tractor_kinds.*highway \(semi\) tractor or a farm tractor, so ask which/);
  assert.match(s, /say none are listed at any price; never suggest that a bigger budget would find one/);
  assert.match(s, /give a range or say it varies rather than a precise number you are not sure of/);
  assert.match(s, /If the buyer questions something you said, answer that point directly first/);
});

test('B73 buyer figures in "grand"; mixed finance messages pass with a flag, finance-only messages keep the fixed reply', () => {
  assert.deepEqual(buyerFigures('under 15 grand'), [15000]); assert.deepEqual(buyerFigures('my grandson is 12'), []);
  assert.equal(inputGuard('do you have any dump trucks and what would payments be', 1500).financeAsked, true);
  assert.equal(inputGuard('is this one 4wd? also what credit score do I need', 1500).financeAsked, true);
  for (const t of ['what would my monthly payment be on this?', 'whats the APR', 'can I get approved with bad credit and what rate'])
    assert.equal(inputGuard(t, 1500).kind, 'finance', t);
});
