'use strict';
// debary-hero-keep.test.js - HERO-PHOTO-KEEP-001 (Chief Sam 1 DeBary hero durability ruling, 2026-12-03; Fresh -926/-927/-929).
// The receiver keeps a human-selected DeBary hero across Mon/Wed/Fri runs while the source still carries it; new photos are
// accepted, withdrawn photos removed, the rest keep feed order, and a vanished hero falls back to the feed's own hero rule.
// Unit tests call lib/preserve-hero-photo.js directly; integration tests run the REAL handler against the in-memory Supabase
// fake copied verbatim from debary-branded-photo-exclusion.test.js (harness lines unchanged). Production photo arrays for the
// three Owner-selected units are a read-only capture (fixtures/hero-keep-captured-photos.json).
// Run: node --test netlify/functions/__tests__/debary-hero-keep.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const FIX = require('./fixtures/condition-adjudication-captured-items.json');
const AUTH = require('./helpers/receiver-auth-fixture');

const clone = (x) => JSON.parse(JSON.stringify(x));
const DEALER = 'DeBary Truck Sales';
const LID = '2024795';
const MAP = 'Mid-Atlantic Power & Equipment';
const MAP_LID = '258245863';
const dbtUrl = (lid) => 'https://www.debarytrucksales.com/inventory/test-' + lid; // SYNTHETIC identity URL
// Copy of the captured item with only the identity fields changed (stock, listing id, URL, optional VIN).
function itemAs(lid, stock, over) {
  const it = clone(FIX.items[LID].item);
  return Object.assign(it, { source_listing_id: String(lid), stock: String(stock), source_url: dbtUrl(lid) }, over || {});
}
function row(stock, lid, over) {
  return Object.assign({ stock, dealer: DEALER, status: 'published', sold: false, sold_type: null, source_listing_id: String(lid),
    source_url: dbtUrl(lid), subcategory_locked: false, model_locked: false, vin_locked: false, vin: null, condition: 'Used',
    mileage: '', provenance: null, price: '1' }, over || {});
}

function project(r, cols) {
  if (!cols) return clone(r);
  const out = {};
  for (const c of cols) if (Object.prototype.hasOwnProperty.call(r, c)) out[c] = clone(r[c]);
  return out;
}
const UNIQUE = [
  { name: 'inventory_stock_dealer_unique', key: (r) => (r.stock != null ? r.stock + '|' + r.dealer : null) },
  { name: 'inventory_dealer_source_listing_id_unique', key: (r) => (r.source_listing_id != null ? r.dealer + '|' + r.source_listing_id : null) },
  { name: 'inventory_dealer_source_url_idx', key: (r) => (r.source_url ? r.dealer + '|' + r.source_url : null) },
];
function makeSupabase(rows, opts) {
  const o = opts || {};
  const db = { tables: { inventory: clone(rows), unit_lifecycle_event: [] }, writes: [], rejected: [] };
  class Query {
    constructor(table) { this.table = table; this.op = 'select'; this.filters = []; this.payload = null; this.wantRows = false; this.cols = null; }
    select(cols) {
      this.wantRows = true;
      this.cols = (typeof cols === 'string' && cols.trim() !== '' && cols.trim() !== '*') ? cols.split(',').map((c) => c.trim()) : null;
      return this;
    }
    eq(k, v) { this.filters.push([k, v]); return this; }
    update(p) { this.op = 'update'; this.payload = clone(p); return this; }
    insert(arr) { this.op = 'insert'; this.payload = clone(arr); return this; }
    then(resolve, reject) { try { resolve(this.exec()); } catch (e) { reject(e); } }
    exec() {
      const t = db.tables[this.table] || (db.tables[this.table] = []);
      const hit = (r) => this.filters.every(([k, v]) => String(r[k]) === String(v));
      if (this.op === 'select') return { data: t.filter(hit).map((r) => project(r, this.cols)), error: null };
      if (this.op === 'insert') {
        if (this.table === 'inventory') {
          if (o.failInsert) { db.rejected.push({ payload: this.payload, reason: 'simulated' }); return { data: null, error: { message: 'simulated insert failure' } }; }
          for (const r of this.payload) {
            const withDefaults = Object.assign({ status: 'published' }, r); // DB column default for status
            for (const u of UNIQUE) {
              const k = u.key(withDefaults);
              if (k && t.some((x) => u.key(x) === k)) {
                db.rejected.push({ payload: this.payload, reason: u.name });
                return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "' + u.name + '"' } };
              }
            }
          }
          for (const r of this.payload) t.push(Object.assign({ status: 'published' }, clone(r)));
        } else {
          for (const r of this.payload) t.push(clone(r));
        }
        db.writes.push({ table: this.table, op: 'insert', payload: this.payload });
        return { data: null, error: null };
      }
      const matched = t.filter(hit);
      for (const r of matched) Object.assign(r, clone(this.payload));
      db.writes.push({ table: this.table, op: 'update', filters: this.filters, payload: this.payload });
      return { data: this.wantRows ? matched.map((r) => project(r, this.cols)) : null, error: null };
    }
  }
  return { db, client: { from: (t) => new Query(t) } };
}

const RECEIVER = path.resolve(__dirname, '../sync-truckpaper-background.js');
const SUPABASE_JS = require.resolve('@supabase/supabase-js', { paths: [path.dirname(RECEIVER)] });

async function runSync({ dealer, rows, items, opts }) {
  const { db, client } = makeSupabase(rows, opts);
  const logs = [];
  require.cache[SUPABASE_JS] = { id: SUPABASE_JS, filename: SUPABASE_JS, loaded: true, exports: { createClient: () => client } };
  delete require.cache[RECEIVER];
  process.env.APIFY_API_TOKEN = 'test';
  delete process.env.ANTHROPIC_API_KEY;
  AUTH.armReceiverAuth(dealer);
  const realFetch = global.fetch;
  global.fetch = AUTH.withApprovedRun(async (url) => {
    if (String(url).includes('api.apify.com/v2/datasets/')) return { ok: true, json: async () => clone(items) };
    throw new Error('unexpected fetch ' + url);
  });
  const quiet = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = (...a) => logs.push(a.join(' '));
  let body;
  try {
    const res = await require(RECEIVER).handler(AUTH.authedEvent({ defaultDatasetId: 'ds-test', dealerName: dealer, dryRun: false }));
    assert.equal(res.statusCode, 200, 'handler returned ' + res.statusCode + ' ' + res.body);
    body = JSON.parse(res.body);
  } finally {
    [console.log, console.warn, console.error] = quiet;
    global.fetch = realFetch;
  }
  const inv = db.writes.filter((w) => w.table === 'inventory');
  return { db, logs, body, updates: inv.filter((w) => w.op === 'update'), inserts: inv.filter((w) => w.op === 'insert').flatMap((w) => w.payload),
    events: db.tables.unit_lifecycle_event };
}
const byStock = (db, s) => db.tables.inventory.find((r) => r.stock === s);

const RX = require(RECEIVER);
const { preserveSelectedHero, photoKey } = require('../lib/preserve-hero-photo');
const CAP = require('./fixtures/hero-keep-captured-photos.json').photos;
const BRAND = { url: 'https://static.overfuel.com/photos-overlay/1320/999/SYNTHETIC-BRANDED-FRAME-1.webp?v=d59ad6d7', isstock: 0, sortorder: 1 };
const urls = (a) => a.map((p) => p.url);
const P = (n, v) => ({ url: 'https://static.overfuel.com/photos-overlay/1320/42/P' + n + '.webp?v=' + (v || 'd59ad6d7'), isstock: 0, sortorder: n });
// Overfuel source array whose receiver output (reorderDbtPhotos: drop #1, then [#3, #2, #4...]) equals `feedOut`.
const sourceFor = (feedOut) => [BRAND, feedOut[1], feedOut[0]].concat(feedOut.slice(2));
// The order the receiver produced before the Owner swap = the captured array with the swap undone.
const PRE = {
  'DBT-7992': [CAP['DBT-7992'][1], CAP['DBT-7992'][0]].concat(CAP['DBT-7992'].slice(2)),
  'DBT-7872': [CAP['DBT-7872'][1], CAP['DBT-7872'][0]],
  'DBT-DB7067': [CAP['DBT-DB7067'][1], CAP['DBT-DB7067'][2], CAP['DBT-DB7067'][0]].concat(CAP['DBT-DB7067'].slice(3)),
};
const LIDS = { 'DBT-7992': '2251270', 'DBT-7872': '1816428', 'DBT-DB7067': '840637' };
function unitRun(stock, feedOut, storedPhotos) {
  const lid = LIDS[stock];
  const it = itemAs(lid, stock.replace('DBT-', ''), { photos: clone(sourceFor(feedOut)) });
  return runSync({ dealer: DEALER, rows: [row(stock, lid, { source_url: it.source_url, photos: clone(storedPhotos) })], items: [it] });
}

// ---------- unit: identity ----------
test('K0: photoKey - Overfuel ignores ?v=, Sandhills is its id, keyless is null', () => {
  assert.equal(photoKey(P(3, 'aaaa')), photoKey(P(3, 'bbbb')));
  assert.notEqual(photoKey(P(3)), photoKey(P(4)));
  assert.equal(photoKey({ url: 'https://media.sandhills.com/img.axd?id=11029065781&wid=1&checksum=X' }), 'sandhills:11029065781');
  assert.equal(photoKey('https://media.sandhills.com/img.axd?id=11029065781&wid=2&checksum=Y'), 'sandhills:11029065781');
  assert.equal(photoKey({}), null); assert.equal(photoKey(null), null); assert.equal(photoKey({ url: '  ' }), null);
});

// ---------- unit: rule ----------
test('K1: stored hero still in feed - moved first, rest keeps FEED order, feed objects returned', () => {
  const feed = [P(1), P(2), P(3), P(4)];
  const out = preserveSelectedHero([P(3, 'old'), P(9), P(1)], feed);
  assert.deepEqual(out, [feed[2], feed[0], feed[1], feed[3]]);
  assert.equal(out[0], feed[2], 'fresh feed object (new ?v=) kept, not the stored one');
});
test('K2: new dealer photos accepted; withdrawn photos removed; membership equals the feed', () => {
  const out = preserveSelectedHero([P(3), P(1), P(2), P(4)], [P(1), P(3), P(5)]);
  assert.deepEqual(urls(out), urls([P(3), P(1), P(5)]));
});
test('K3: fallback - stored hero withdrawn by the source: feed returned unchanged', () => {
  const feed = [P(1), P(2)];
  assert.equal(preserveSelectedHero([P(7), P(1)], feed), feed);
});
test('K4: no-op cases return the feed array itself (already first, empty/missing stored, <2 feed, keyless stored hero)', () => {
  const feed = [P(1), P(2)];
  assert.equal(preserveSelectedHero([P(1), P(2)], feed), feed);
  assert.equal(preserveSelectedHero([], feed), feed);
  assert.equal(preserveSelectedHero(null, feed), feed);
  assert.equal(preserveSelectedHero([{}], feed), feed);
  const one = [P(1)]; assert.equal(preserveSelectedHero([P(9)], one), one);
  assert.deepEqual(preserveSelectedHero([P(1)], []), []);
  assert.equal(preserveSelectedHero([P(1)], null), null);
});
test('K5: duplicate or keyless feed entries - feed order unchanged (HGR-PHOTO-ORDER-001 rule)', () => {
  const dup = [P(1), P(2), P(2, 'x')];
  assert.equal(preserveSelectedHero([P(2)], dup), dup);
  const keyless = [P(1), P(2), { name: 'x' }];
  assert.equal(preserveSelectedHero([P(2)], keyless), keyless);
});
test('K6: not positional - same position, different photo is NOT preserved', () => {
  const feed = [P(1), P(2)];
  assert.equal(preserveSelectedHero([P(8), P(2)], feed), feed);
});

// ---------- REAL handler, production captures ----------
for (const stock of ['DBT-7992', 'DBT-7872', 'DBT-DB7067']) {
  test('K7 ' + stock + ': REAL handler - unchanged source gallery: stored Owner-selected order is written back exactly', async () => {
    const r = await unitRun(stock, PRE[stock], CAP[stock]);
    assert.equal(r.updates.length, 1);
    assert.deepEqual(r.updates[0].payload.photos, CAP[stock]);
    assert.deepEqual(byStock(r.db, stock).photos, CAP[stock]);
  });
}
test('K8 DBT-7992: REAL handler - dealer adds a photo and withdraws another; Owner hero kept; ?v= refresh honoured', async () => {
  const fresh = PRE['DBT-7992'].map((p) => Object.assign({}, p, { url: p.url.replace('v=d59ad6d7', 'v=feedcafe') }));
  const added = { url: 'https://static.overfuel.com/photos-overlay/1320/2251270/NEW-PHOTO-99.webp?v=feedcafe', isstock: 0, sortorder: 99 };
  const feedOut = fresh.filter((_, i) => i !== 5).concat([added]);
  const r = await unitRun('DBT-7992', feedOut, CAP['DBT-7992']);
  const out = r.updates[0].payload.photos;
  assert.equal(out[0].url, fresh[1].url, 'Owner hero (front 3/4) first, with the refreshed URL');
  assert.deepEqual(urls(out), urls([fresh[1], fresh[0]].concat(fresh.slice(2).filter((_, i) => i !== 3), [added])));
  assert.ok(!urls(out).includes(fresh[5].url), 'withdrawn photo removed');
  assert.equal(out.length, 23);
});
test('K9 DBT-DB7067: REAL handler - Owner hero withdrawn by DeBary: safe fallback to the feed hero rule', async () => {
  const feedOut = PRE['DBT-DB7067'].filter((p) => p.url !== CAP['DBT-DB7067'][0].url);
  const r = await unitRun('DBT-DB7067', feedOut, CAP['DBT-DB7067']);
  assert.deepEqual(r.updates[0].payload.photos, feedOut);
});
test('K10: REAL handler - non-curated row (stored hero = feed hero) is unchanged: pre-fix output, byte-identical', async () => {
  const it = clone(FIX.items[LID].item);
  const src = it.photos;
  const prefix = [src[2], src[1]].concat(src.slice(3));
  const r = await runSync({ dealer: DEALER, rows: [row('DBT-7926', LID, { source_url: it.source_url, photos: clone(prefix) })], items: [it] });
  assert.deepEqual(r.updates[0].payload.photos, prefix);
});
test('K11: REAL handler - row with no stored photos (B7 shape) keeps the pre-fix feed output', async () => {
  const it = clone(FIX.items[LID].item);
  const src = it.photos.map((p) => p.url);
  const r = await runSync({ dealer: DEALER, rows: [row('DBT-7926', LID, { source_url: it.source_url })], items: [it] });
  assert.deepEqual(urls(r.updates[0].payload.photos), [src[2], src[1]].concat(src.slice(3)));
});
test('K12: REAL handler - NEW DeBary draft INSERT is unaffected by the rule', async () => {
  const it = clone(FIX.items[LID].item);
  const src = it.photos.map((p) => p.url);
  const r = await runSync({ dealer: DEALER, rows: [], items: [it] });
  assert.equal(r.inserts.length, 1);
  assert.deepEqual(urls(r.inserts[0].photos), [src[2], src[1]].concat(src.slice(3)));
});
test('K13: REAL handler - other dealers are untouched (MAP stored hero not preserved)', async () => {
  const it = clone(FIX.items[MAP_LID] ? FIX.items[MAP_LID].item : FIX.items[LID].item);
  if (!FIX.items[MAP_LID]) { it.source_listing_id = MAP_LID; it.source_url = 'https://www.truckpaper.com/listing/for-sale/' + MAP_LID; }
  it.photos = [P(1), P(2), P(3)];
  const r = await runSync({ dealer: MAP, rows: [{ stock: String(it.stock), dealer: MAP, status: 'published', sold: false, sold_type: null,
    source_listing_id: String(it.source_listing_id), source_url: it.source_url, subcategory_locked: false, model_locked: false, vin_locked: false,
    vin: null, condition: 'Used', mileage: '', provenance: null, price: '1', photos: [P(3), P(1), P(2)] }], items: [it] });
  const upd = r.updates.find((u) => u.payload && Array.isArray(u.payload.photos));
  assert.ok(upd, 'an UPDATE carrying photos was written');
  assert.equal(upd.payload.photos[0].url, P(1).url, 'MAP keeps feed order');
});
test('K14: scope constant and the existing-row SELECT asks for photos', () => {
  assert.deepEqual([...RX.HERO_PRESERVE_DEALERS], ['DeBary Truck Sales']);
  const srcTxt = require('fs').readFileSync(RECEIVER, 'utf8');
  assert.ok(srcTxt.includes(".select('id,stock,source_listing_id,subcategory_locked,model_locked,vin_locked,source_url,provenance,vin,condition,mileage,status,price,updated_at,photos')"));
});
