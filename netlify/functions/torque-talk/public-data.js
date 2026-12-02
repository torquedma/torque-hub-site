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
const SEARCH_COLUMNS = ['stock', 'year', 'make', 'model', 'trim', 'price', 'category', 'mileage', 'hours', 'sold',
  'listing_state', 'public_city', 'public_state'];

const STOCK_RE = /^[A-Za-z0-9][A-Za-z0-9-]{1,23}$/;
const TEXT_FILTER_RE = /^[A-Za-z0-9 &/-]{1,40}$/;
const DESCRIPTION_MAX = 1500;

class PublicDataError extends Error { constructor(code) { super(code); this.name = 'PublicDataError'; this.code = code; } }

function isLive(row) {
  return row && row.listing_state === 'live' && row.sold !== true && Number(row.price) > 0;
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

function toFacts(row) {
  const f = {};
  for (const c of LISTING_COLUMNS) {
    if (c === 'sold' || c === 'listing_state') continue;
    if (row[c] !== null && row[c] !== undefined && row[c] !== '') f[c] = row[c];
  }
  if (typeof f.description === 'string') f.description = f.description.slice(0, DESCRIPTION_MAX);
  if (f.price !== undefined) f.price = Number(f.price);
  return f;
}

// One unit by stock. Returns { status: 'live', facts } | { status: 'not_listed' } | { status: 'invalid' } | { status: 'ambiguous' }.
async function getListing(cfg, fetchImpl, stock) {
  if (typeof stock !== 'string' || !STOCK_RE.test(stock)) return { status: 'invalid' };
  const q = `select=${LISTING_COLUMNS.join(',')}&stock=eq.${encodeURIComponent(stock)}&listing_state=eq.live&limit=2`;
  const rows = (await rest(cfg, fetchImpl, q)).filter(isLive);
  if (rows.length === 0) return { status: 'not_listed' };
  if (rows.length > 1) return { status: 'ambiguous' };
  return { status: 'live', facts: toFacts(rows[0]) };
}

function cleanFilters(f) {
  const out = {};
  if (!f || typeof f !== 'object') return out;
  for (const k of ['make', 'category']) {
    if (typeof f[k] === 'string' && TEXT_FILTER_RE.test(f[k].trim())) out[k] = f[k].trim();
  }
  for (const [k, lo, hi] of [['year_min', 1950, 2100], ['year_max', 1950, 2100], ['price_max', 1, 10000000]]) {
    const v = Number(f[k]);
    if (f[k] !== null && f[k] !== undefined && Number.isInteger(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

// Up to 5 live, priced units. Price filtering is done here (column type not relied on — G7 U4).
async function searchInventory(cfg, fetchImpl, filters) {
  const f = cleanFilters(filters);
  const parts = [`select=${SEARCH_COLUMNS.join(',')}`, 'listing_state=eq.live', 'limit=50'];
  if (f.make) parts.push(`make=ilike.${encodeURIComponent(f.make)}`);
  if (f.category) parts.push(`category=ilike.${encodeURIComponent(f.category)}`);
  if (f.year_min) parts.push(`year=gte.${f.year_min}`);
  if (f.year_max) parts.push(`year=lte.${f.year_max}`);
  const rows = (await rest(cfg, fetchImpl, parts.join('&')))
    .filter(isLive)
    .filter(r => !f.price_max || Number(r.price) <= f.price_max)
    .slice(0, 5)
    .map(r => {
      const o = {};
      for (const c of SEARCH_COLUMNS) if (c !== 'sold' && c !== 'listing_state' && r[c] !== null && r[c] !== undefined) o[c] = r[c];
      o.price = Number(o.price);
      return o;
    });
  return { filters: f, results: rows };
}

module.exports = { PUBLIC_CONTRACT, LISTING_COLUMNS, SEARCH_COLUMNS, STOCK_RE, getListing, searchInventory, cleanFilters, PublicDataError };
