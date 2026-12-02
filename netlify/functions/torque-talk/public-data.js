'use strict';
// Public-data adapter. Reads ONLY the anonymous public contract (inventory_public_detail, 32 granted columns) with the
// PUBLIC key. No service key, no authenticated session, no other table. Unit must be listing_state = 'live'.

// The verified 32-column anon grant on inventory_public_detail (standing rule rev 3).
const PUBLIC_CONTRACT = ['stock', 'year', 'make', 'model', 'trim', 'price', 'photos', 'dealer', 'category', 'subcategory',
  'mileage', 'engine', 'horsepower', 'hours', 'fuel', 'condition', 'transmission', 'drivetrain', 'description', 'sold', 'vin',
  'id', 'buyer_intelligence', 'listing_state', 'public_phone', 'cta_phone', 'tracking_scope', 'public_street', 'public_city',
  'public_state', 'public_zip', 'public_geo_scope'];

// What Torque Talk actually reads (a strict subset). No phones, street, photos, ids or buyer_intelligence reach the model.
const LISTING_COLUMNS = ['stock', 'year', 'make', 'model', 'trim', 'price', 'dealer', 'category', 'subcategory', 'mileage',
  'engine', 'horsepower', 'hours', 'fuel', 'condition', 'transmission', 'drivetrain', 'description', 'sold', 'listing_state',
  'public_city', 'public_state'];
const SEARCH_COLUMNS = ['stock', 'year', 'make', 'model', 'trim', 'price', 'category', 'subcategory', 'mileage', 'hours', 'sold',
  'listing_state', 'public_city', 'public_state'];

const STOCK_RE = /^[A-Za-z0-9][A-Za-z0-9-]{1,23}$/;
const TEXT_FILTER_RE = /^[A-Za-z0-9 &/-]{1,40}$/;
const DESCRIPTION_MAX = 900;          // the page's own unit (B2)
const OTHER_DESCRIPTION_MAX = 400;    // a second unit looked up by stock (B2)
const SEARCH_PAGE = 1000;             // PostgREST page size; pages are read until a short page (the whole eligible marketplace)
const SEARCH_MAX_PAGES = 20;          // safety stop only (20,000 rows); hitting it is an error, never a silent truncation
const SEARCH_RESULTS = 5;

// Strict shared price parser (A1). Accepts exactly the public formats in use: "26950", "$26950", "$26,950" (comma groups of 3),
// optionally with ".dd" cents, or a JSON number. Anything else (blank, "Call", "26,95", "$1,2345", negative, zero) → null.
const PRICE_RE = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/;
function parsePrice(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = PRICE_RE.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) + (m[2] ? Number('0.' + m[2]) : 0);
  return Number.isFinite(n) && n > 0 ? n : null;
}
// Whole-number counts (mileage, hours) in the same public formats ("91117", "361,779"). Anything else → null.
const COUNT_RE = /^(\d{1,3}(?:,\d{3})+|\d+)$/;
function parseCount(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null;
  if (typeof v !== 'string') return null;
  const m = COUNT_RE.exec(v.trim());
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

class PublicDataError extends Error { constructor(code) { super(code); this.name = 'PublicDataError'; this.code = code; } }

function isLive(row) {
  return !!row && row.listing_state === 'live' && row.sold !== true && parsePrice(row.price) !== null;
}

async function rest(cfg, fetchImpl, query) {
  let res;
  try {
    res = await fetchImpl(`${cfg.supabaseUrl}/rest/v1/inventory_public_detail?${query}`, {
      method: 'GET',
      headers: { apikey: cfg.supabasePublicKey, Authorization: `Bearer ${cfg.supabasePublicKey}`, Accept: 'application/json' },
    });
  } catch (e) {
    throw new PublicDataError('public_data_unreachable');
  }
  if (!res.ok) throw new PublicDataError('public_data_status');
  const rows = await res.json().catch(() => null);
  if (!Array.isArray(rows)) throw new PublicDataError('public_data_shape');
  return rows;
}

function toFacts(row, descMax = DESCRIPTION_MAX) {
  const f = {};
  for (const c of LISTING_COLUMNS) {
    if (c === 'sold' || c === 'listing_state') continue;
    if (row[c] !== null && row[c] !== undefined && row[c] !== '') f[c] = row[c];
  }
  if (typeof f.description === 'string') f.description = f.description.slice(0, descMax);
  f.price = parsePrice(row.price);
  return f;
}

// One unit by stock. Returns { status: 'live', facts } | { status: 'not_listed' } | { status: 'invalid' } | { status: 'ambiguous' }.
async function getListing(cfg, fetchImpl, stock, descMax = DESCRIPTION_MAX) {
  if (typeof stock !== 'string' || !STOCK_RE.test(stock)) return { status: 'invalid' };
  const q = `select=${LISTING_COLUMNS.join(',')}&stock=eq.${encodeURIComponent(stock)}&listing_state=eq.live&limit=2`;
  const rows = (await rest(cfg, fetchImpl, q)).filter(isLive);
  if (rows.length === 0) return { status: 'not_listed' };
  if (rows.length > 1) return { status: 'ambiguous' };
  return { status: 'live', facts: toFacts(rows[0], descMax) };
}

function cleanFilters(f) {
  const out = {};
  if (!f || typeof f !== 'object') return out;
  for (const k of ['make', 'category', 'keyword']) {
    if (typeof f[k] === 'string' && TEXT_FILTER_RE.test(f[k].trim())) out[k] = f[k].trim();
  }
  for (const [k, lo, hi] of [['year_min', 1950, 2100], ['year_max', 1950, 2100], ['price_min', 1, 10000000], ['price_max', 1, 10000000],
    ['mileage_max', 1, 5000000]]) {
    const v = Number(f[k]);
    if (f[k] !== null && f[k] !== undefined && Number.isInteger(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

// Every live row, paged until a short page (A2: the full eligible marketplace, no fixed row ceiling). Only the search columns.
// Order is stock then id (the unique row id), so paging is deterministic even if a stock number were duplicated.
async function allLiveRows(cfg, fetchImpl) {
  const rows = [];
  for (let page = 0; page < SEARCH_MAX_PAGES; page++) {
    const batch = await rest(cfg, fetchImpl,
      `select=${SEARCH_COLUMNS.join(',')}&listing_state=eq.live&order=stock.asc,id.asc&limit=${SEARCH_PAGE}&offset=${page * SEARCH_PAGE}`);
    rows.push(...batch);
    if (batch.length < SEARCH_PAGE) return rows;
  }
  throw new PublicDataError('public_data_too_many');
}

function words(s) { return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2); }

// B2: buyer uses → suitable body words. A buyer's use ("landscaping") is not a body type, so matching it literally against
// body fields finds almost nothing. Each use becomes ONE search concept satisfied by any of its body words. These are
// starting points for suitable units, not a guarantee that every match suits the job (the model must still stay within
// listing facts).
const USE_BODIES = {
  landscape: ['dump', 'flatbed', 'stake', 'landscape', 'box'],
  tree: ['bucket', 'chipper', 'chip', 'dump'],
  equipment_hauling: ['equipment', 'lowboy', 'flatbed', 'deckover', 'tilt', 'dovetail'],
};
const USE_WORDS = {
  landscape: 'landscape', landscaping: 'landscape', landscaper: 'landscape', landscapers: 'landscape', lawn: 'landscape', mulch: 'landscape',
  tree: 'tree', trees: 'tree', arborist: 'tree', arborists: 'tree', trimming: 'tree',
};
const HAUL_WORDS = new Set(['haul', 'hauling', 'transport', 'transporting', 'move', 'moving']);

// Keyword → concepts. Each concept is a set of body words; a unit scores one point per concept it satisfies.
function keywordConcepts(keyword) {
  const ws = [...new Set(words(keyword))];
  const concepts = [];
  const used = new Set();
  if (ws.includes('equipment') && ws.some(w => HAUL_WORDS.has(w))) {
    concepts.push(new Set(USE_BODIES.equipment_hauling));
    used.add('equipment'); ws.filter(w => HAUL_WORDS.has(w)).forEach(w => used.add(w));
  }
  const useSeen = new Set();
  for (const w of ws) {
    if (used.has(w)) continue;
    const use = USE_WORDS[w];
    if (use) { if (!useSeen.has(use)) { useSeen.add(use); concepts.push(new Set(USE_BODIES[use])); } continue; }
    concepts.push(new Set([w]));
  }
  return concepts;
}

// Up to 5 matching live, priced units from the whole marketplace (A2/B3). Filtering, keyword matching and ordering happen
// here on parsed values (the public price, year and mileage columns are text). Keyword concepts (plain words, or a buyer's
// use expanded to suitable body words — B2) are matched against make, model, trim, category and subcategory; units matching
// more concepts rank first, then lower price. Results are compact.
async function searchInventory(cfg, fetchImpl, filters) {
  const f = cleanFilters(filters);
  const kw = f.keyword ? keywordConcepts(f.keyword) : [];
  const lc = v => String(v || '').toLowerCase();
  const scored = [];
  for (const r of await allLiveRows(cfg, fetchImpl)) {
    if (!isLive(r)) continue;
    const price = parsePrice(r.price);
    const year = parseCount(String(r.year == null ? '' : r.year));
    const miles = parseCount(r.mileage);
    if (f.make && lc(r.make) !== lc(f.make)) continue;
    if (f.category && !lc(r.category).includes(lc(f.category)) && !lc(r.subcategory).includes(lc(f.category))) continue;
    if (f.year_min && !(year >= f.year_min)) continue;
    if (f.year_max && !(year !== null && year <= f.year_max)) continue;
    if (f.price_min && price < f.price_min) continue;
    if (f.price_max && price > f.price_max) continue;
    if (f.mileage_max && !(miles !== null && miles <= f.mileage_max)) continue;
    let score = 0;
    if (kw.length) {
      const hay = new Set(words([r.make, r.model, r.trim, r.category, r.subcategory].join(' ')));
      score = kw.filter(c => [...c].some(w => hay.has(w))).length;
      if (score === 0) continue;
    }
    scored.push({ r, price, year, miles, score });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.price - b.price) || String(a.r.stock).localeCompare(String(b.r.stock)));
  const results = scored.slice(0, SEARCH_RESULTS).map(({ r, price, year, miles }) => {
    const o = { stock: r.stock, year, make: r.make || undefined, model: r.model || undefined,
      body: r.trim || r.subcategory || undefined, price, miles: miles === null ? undefined : miles,
      loc: [r.public_city, r.public_state].filter(Boolean).join(', ') || undefined };
    for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null) delete o[k];
    return o;
  });
  return { filters: f, total_matches: scored.length, results };
}

module.exports = { PUBLIC_CONTRACT, LISTING_COLUMNS, SEARCH_COLUMNS, STOCK_RE, DESCRIPTION_MAX, OTHER_DESCRIPTION_MAX, getListing, searchInventory, keywordConcepts, USE_BODIES,
  cleanFilters, parsePrice, parseCount, PublicDataError };
