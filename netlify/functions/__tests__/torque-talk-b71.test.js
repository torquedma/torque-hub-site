'use strict';
// Torque Talk B7.1 (Chief 1): F1 generalized inventory terminology, F2 transmission filter, F3 internal sources never served,
// F7 emphasis rendering. Offline only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const publicData = require('../torque-talk/public-data.js');
const { instructionsFor } = require('../torque-talk/index.js');
const { TOOLS } = require('../torque-talk/provider.js');

const R = (stock, o) => Object.assign({ stock, year: '2018', make: 'Isuzu', model: 'NPR', trim: '', price: '30000', category: 'Trucks', subcategory: 'Box Truck',
  mileage: '100000', hours: null, listing_state: 'live', sold: false, transmission: '', dealer: 'DeBary Truck Sales', public_city: 'Sanford', public_state: 'FL' }, o);
const ROWS = [
  R('DBT-R1', { subcategory: 'Refrigerated Truck', trim: 'Refrigerated Truck', transmission: 'Automatic' }),
  R('DBT-R2', { subcategory: 'Refrigerated Truck', price: '35000' }),
  R('TTS-T1', { category: 'Trailers', subcategory: 'Reefer Trailer', make: 'Great Dane', price: '12500', mileage: null }),
  R('MPX-D1', { subcategory: 'Day Cab Tractor', make: 'Freightliner', price: '28000', transmission: 'Eaton Fuller Manual' }),
  R('MPX-D2', { subcategory: 'Day Cab Tractor', make: 'Volvo', price: '29000', transmission: 'Automatic - Automatic' }),
  R('MPX-D3', { subcategory: 'Day Cab Tractor', make: 'Mack', price: '25000', transmission: '' }),
  R('DBT-B1', { subcategory: 'Box Truck', price: '20000', transmission: 'Allison Automatic with PTO Gear' }),
  R('JOE-T1', { category: 'Farm', subcategory: 'Tractor', make: 'Kubota', price: '20000', transmission: 'Gear', mileage: null }),
];
const fetchRows = async (u) => { const p = new URL(u).searchParams; const off = +p.get('offset') || 0; return { ok: true, status: 200, json: async () => ROWS.slice(off, off + (+p.get('limit'))) }; };
const CFG = { supabaseUrl: 'https://synthetic.invalid', supabasePublicKey: 'k' };
const N = { keyword: null, make: null, category: null, dealer: null, transmission: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null, page: null };
const search = o => publicData.searchInventory(CFG, fetchRows, Object.assign({}, N, o));
const stocks = r => r.results.map(x => x.stock);

test('B71-F1 generalized terminology: same-meaning buyer words reach the listed type (keyword and category); plurals match', async () => {
  for (const kw of ['reefer truck', 'refrigerated trucks', 'freezer truck', 'cold storage truck']) {
    const r = await search({ keyword: kw });
    assert.deepEqual(stocks(r).slice(0, 2).sort(), ['DBT-R1', 'DBT-R2'], kw);
  }
  assert.deepEqual(stocks(await search({ category: 'reefer truck' })).sort(), ['DBT-R1', 'DBT-R2']);
  assert.deepEqual(stocks(await search({ category: 'Refrigerated Truck' })).sort(), ['DBT-R1', 'DBT-R2']);
  assert.deepEqual(stocks(await search({ keyword: 'semi trucks' })).slice(0, 3).sort(), ['MPX-D1', 'MPX-D2', 'MPX-D3']);
  assert.deepEqual(stocks(await search({ category: 'semi' })).sort(), ['MPX-D1', 'MPX-D2', 'MPX-D3']);
  assert.deepEqual(publicData.keywordConcepts('any used dump trucks for sale').map(c => [...c].sort()), [['dump', 'dumper', 'tipper'], ['truck']], 'filler words carry no concept');
  assert.equal(publicData.TERM_GROUPS.length <= 15, true, 'a short general vocabulary, not a rule per phrase');
  assert.match(instructionsFor('X-1'), /Before telling a buyer nothing is listed, search again with the listed type name as the category/);
});

test('B71-F2 transmission filter: automatic/manual from the published field; unstated listings counted, never guessed', async () => {
  assert.equal(publicData.transmissionKind('Allison Automatic with PTO Gear'), 'automatic');
  assert.equal(publicData.transmissionKind('Automatic - Automatic'), 'automatic');
  assert.equal(publicData.transmissionKind('Eaton Fuller Manual'), 'manual');
  assert.equal(publicData.transmissionKind('Manual - 9-speed'), 'manual');
  for (const v of ['', null, 'Gear', 'Hydrostatic']) assert.equal(publicData.transmissionKind(v), null, String(v));
  const a = await search({ category: 'Day Cab Tractor', transmission: 'automatic', price_max: 30000 });
  assert.deepEqual(stocks(a), ['MPX-D2']); assert.equal(a.transmission_not_stated, 1); assert.equal(a.results[0].transmission, 'automatic');
  const m = await search({ category: 'Day Cab Tractor', transmission: 'manual' });
  assert.deepEqual(stocks(m), ['MPX-D1']); assert.equal(m.transmission_not_stated, 1);
  assert.equal((await search({ category: 'Day Cab Tractor' })).transmission_not_stated, undefined, 'no count without the filter');
  assert.ok(publicData.SEARCH_COLUMNS.includes('transmission') && publicData.PUBLIC_CONTRACT.includes('transmission'));
  const s = TOOLS.find(t => t.name === 'search_inventory');
  assert.ok(s.parameters.required.includes('transmission')); assert.deepEqual(s.parameters.properties.transmission, { type: ['string', 'null'] });
});

test('B71-F3 internal source files are never served: forced 404 rules first; existing rules kept', () => {
  const lines = fs.readFileSync(path.join(__dirname, '../../../_redirects'), 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('#'));
  assert.deepEqual(lines.slice(0, 3).map(l => l.trim().split(/\s+/)), [['/knowledge/*', '/not-found', '404!'], ['/tools/*', '/not-found', '404!'],
    ['/netlify/functions/torque-talk/*', '/not-found', '404!']]);
  assert.deepEqual(lines.slice(3), ['/lender-board/ash /lender-board/L002/ 301', '/lender-board/twaddle /lender-board/L001/ 301']);
  assert.ok(fs.existsSync(path.join(__dirname, '../../../knowledge/torque-talk')), 'sources stay in the repository (one source of truth), only unserved');
});

test('B71-F7 single-asterisk or underscore emphasis renders as <em>, never raw asterisks; bold, links and literal asterisks intact', () => {
  const { formatReply } = require('../../../js/torque-talk-widget.js');
  const created = [];
  const el = tag => { const e = { tag, children: [], textContent: '', appendChild(c) { this.children.push(c); return c; } }; created.push(e); return e; };
  global.document = { createElement: el, createDocumentFragment: () => el('#frag'), createTextNode: t => ({ tag: '#text', textContent: t }) };
  const flat = n => n.tag === '#text' ? n.textContent : n.tag === 'a' ? '[' + n.textContent + ']' :
    (n.tag === 'em' ? '<em>' : n.tag === 'strong' ? '<b>' : '') + n.children.map(flat).join('') + (n.tag === 'em' ? '</em>' : n.tag === 'strong' ? '</b>' : '');
  try {
    const out = t => flat(formatReply(t, [{ stock: 'HGR-VF116397', path: '/vehicle.html?stock=HGR-VF116397' }]));
    assert.equal(out('Start with HGR-VF116397, *if your side-by-side fits the rear opening*.'), 'Start with [HGR-VF116397], <em>if your side-by-side fits the rear opening</em>.');
    assert.equal(out('- **Note:** use _caution_ here'), '<b>Note:</b> use <em>caution</em> here');
    assert.equal(out('Price is $5 * 3 units.'), 'Price is $5 * 3 units.');
    assert.equal(out('snake_case_name stays'), 'snake_case_name stays');
  } finally { delete global.document; }
  assert.match(instructionsFor('X-1'), /Plain text \(no italics or headings; \*\*bold\*\* only for a short label\)/);
  const src = fs.readFileSync(path.join(__dirname, '../../../js/torque-talk-widget.js'), 'utf8');
  assert.doesNotMatch(src, /innerHTML|insertAdjacentHTML|outerHTML/);
  const sha = crypto.createHash('sha256').update(src).digest('hex');
  assert.equal(sha, WIDGET_SHA256);
});
const WIDGET_SHA256 = '76fb2c12565adb54307801c9aa301c4577833796224db58811c3fd3a6b35c4f5';
