'use strict';
// Public-data adapter. Reads ONLY the anonymous public contract (inventory_public_detail, 32 granted columns) with the
// PUBLIC key. No service key, no authenticated session, no other table. Unit must be listing_state = 'live'.

// The verified 32-column anon grant on inventory_public_detail (standing rule rev 3).
const PUBLIC_CONTRACT = ['stock', 'year', 'make', 'model', 'trim', 'price', 'photos', 'dealer', 'category', 'subcategory',
  'mileage', 'engine', 'horsepower', 'hours', 'fuel', 'condition', 'transmission', 'drivetrain', 'description', 'sold', 'vin',
  'id', 'buyer_intelligence', 'listing_state', 'public_phone', 'cta_phone', 'tracking_scope', 'public_street', 'public_city',
  'public_state', 'public_zip', 'public_geo_scope'];

// What Torque Talk actually reads (a strict subset). No phones, street, photos or ids reach the model. B4: the published
// Walkaround (buyer_intelligence) is read, but only its buyer-facing fields reach the model (see walkaroundOf).
// B7: the seller's Torque Hub buyer line (cta_phone, the approved public number on every listing) is read so Torque Talk can give
// it when asked (PUB-DEALER-IQ-02 phone rule). No other phone, street, photo or id column reaches the model.
const LISTING_COLUMNS = ['stock', 'year', 'make', 'model', 'trim', 'price', 'dealer', 'category', 'subcategory', 'mileage',
  'engine', 'horsepower', 'hours', 'fuel', 'condition', 'transmission', 'drivetrain', 'description', 'sold', 'listing_state',
  'public_city', 'public_state', 'buyer_intelligence', 'cta_phone'];
const SEARCH_COLUMNS = ['stock', 'year', 'make', 'model', 'trim', 'price', 'dealer', 'category', 'subcategory', 'mileage', 'hours', 'sold',
  'listing_state', 'public_city', 'public_state', 'cta_phone', 'transmission', 'horsepower'];   // B7.4: horsepower (public column) for the horsepower sort

const STOCK_RE = /^[A-Za-z0-9][A-Za-z0-9-]{1,23}$/;
const TEXT_FILTER_RE = /^[A-Za-z0-9 &/'\u2019\u00d7.-]{1,40}$/;   // FQA R1: sizes such as 7' x 16' or 7×16 are kept (they were silently dropped)
// B4: complete published descriptions for every unit (live maximum 3,664 characters on 2026-12-02). The cap is a safety
// limit only, well above any live description; it no longer trims content to save tokens.
const DESCRIPTION_MAX = 6000;
// B4: published Walkaround limits (live maxima on 2026-12-02: 2 Torque Take paragraphs, 6 checklist items).
// B4.1 (Chief ruling): text cap 1,500 → 2,000 so no approved passage is cut (live maximum 1,547 characters, HGR-VF109855).
const WALK_TEXT_MAX = 2000, WALK_ITEMS_MAX = 8;
// B4.1: every public-data request is bounded: at most PUBLIC_DATA_TIMEOUT_MS, and never past the turn's remaining budget.
const PUBLIC_DATA_TIMEOUT_MS = 8000;
const MIN_REQUEST_MS = 250;           // below this the turn deadline is treated as reached (no request is started)
const SEARCH_PAGE = 1000;             // PostgREST page size; pages are read until a short page (the whole eligible marketplace)
const SEARCH_MAX_PAGES = 20;          // safety stop only (20,000 rows); hitting it is an error, never a silent truncation
const SEARCH_RESULTS = 5;             // per page (B7: pages of 5, so a buyer can ask for more without a wall of units)
const SEARCH_MAX_PAGE = 10;
const LISTED_TYPES_MAX = 50;          // B7.4: most-listed type names only (all 106 were sent, about 1.6 KB, on every empty search)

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

// budget (optional): () => milliseconds left in the turn. The request (headers and body) is aborted at the earlier of
// PUBLIC_DATA_TIMEOUT_MS and the turn deadline.
async function rest(cfg, fetchImpl, query, budget) {
  const ms = Math.min(PUBLIC_DATA_TIMEOUT_MS, typeof budget === 'function' ? budget() : Infinity);
  if (!(ms >= MIN_REQUEST_MS)) throw new PublicDataError('public_data_deadline');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    let res;
    try {
      res = await fetchImpl(`${cfg.supabaseUrl}/rest/v1/inventory_public_detail?${query}`, {
        method: 'GET', signal: ctl.signal,
        headers: { apikey: cfg.supabasePublicKey, Authorization: `Bearer ${cfg.supabasePublicKey}`, Accept: 'application/json' },
      });
    } catch (e) {
      throw new PublicDataError(ctl.signal.aborted ? 'public_data_timeout' : 'public_data_unreachable');
    }
    if (!res.ok) throw new PublicDataError('public_data_status');
    const rows = await res.json().catch(() => null);
    if (ctl.signal.aborted) throw new PublicDataError('public_data_timeout');
    if (!Array.isArray(rows)) throw new PublicDataError('public_data_shape');
    return rows;
  } finally {
    clearTimeout(timer);
  }
}

// B4: the buyer-facing fields of the PUBLISHED Walkaround — exactly what the VDP renders (title, Torque Take, Buyer Checklist
// "makes_it_a_yes" and its optional footer) plus the buyer question. Never sent: the dormant makes_it_a_walk list, version,
// uncertainty_type or any other key. Missing, malformed or empty → null (abstentions and holds send nothing).
function walkaroundOf(bi) {
  if (!bi || typeof bi !== 'object' || Array.isArray(bi)) return null;
  const txt = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, WALK_TEXT_MAX) : null);
  const list = v => (Array.isArray(v) ? v.map(txt).filter(Boolean).slice(0, WALK_ITEMS_MAX) : []);
  const df = bi.decision_factors && typeof bi.decision_factors === 'object' ? bi.decision_factors : {};
  const w = {};
  if (txt(bi.title)) w.title = txt(bi.title);
  const take = list(bi.torque_take);
  if (take.length) w.torque_take = take;
  const checks = list(df.makes_it_a_yes);
  if (checks.length) w.buyer_checklist = checks;
  if (checks.length && txt(df.makes_it_a_yes_footer)) w.checklist_note = txt(df.makes_it_a_yes_footer);
  if (txt(bi.buyer_question)) w.buyer_question = txt(bi.buyer_question);
  return Object.keys(w).length ? w : null;
}

function toFacts(row) {
  const f = {};
  for (const c of LISTING_COLUMNS) {
    if (c === 'sold' || c === 'listing_state' || c === 'buyer_intelligence' || c === 'cta_phone') continue;
    if (row[c] !== null && row[c] !== undefined && row[c] !== '') f[c] = row[c];
  }
  if (typeof f.description === 'string') f.description = f.description.slice(0, DESCRIPTION_MAX);
  f.price = parsePrice(row.price);
  if (typeof row.cta_phone === 'string' && row.cta_phone.trim()) f.seller_phone = row.cta_phone.trim();
  const w = walkaroundOf(row.buyer_intelligence);
  if (w) f.walkaround = w;
  return f;
}

// One unit by stock. Returns { status: 'live', facts } | { status: 'not_listed' } | { status: 'invalid' } | { status: 'ambiguous' }.
async function getListing(cfg, fetchImpl, stock, budget) {
  if (typeof stock !== 'string' || !STOCK_RE.test(stock)) return { status: 'invalid' };
  const q = `select=${LISTING_COLUMNS.join(',')}&stock=eq.${encodeURIComponent(stock)}&listing_state=eq.live&limit=2`;
  const rows = (await rest(cfg, fetchImpl, q, budget)).filter(isLive);
  if (rows.length === 0) return { status: 'not_listed' };
  if (rows.length > 1) return { status: 'ambiguous' };
  return { status: 'live', facts: toFacts(rows[0]) };
}

const SORT_NAMES = ['price_low', 'price_high', 'newest', 'lowest_miles', 'lowest_hours', 'highest_gvwr', 'highest_horsepower'];
// B7.4 (Chief 1, item 5): comparative ranking by capacity or power, from published values only. GVWR comes from the Key Details
// "GVWR" line ("- GVWR: 14,000 lb", "14K", "14000 lbs"); horsepower from the public horsepower column ("92 HP") or a Key Details
// "Horsepower"/"Engine Horsepower" line (never PTO horsepower). A unit that does not state the value sorts last and is counted
// in sort_value_not_stated; nothing is estimated.
const GVWR_LABEL_RE = /^(gvwr|gvw rating|gross vehicle weight rating)$/i;
const HP_LABEL_RE = /^(horsepower|engine horsepower|hp|engine hp)$/i;
function keyDetailLines(description) {
  const d = String(description || '');
  const at = d.indexOf('Key Details');
  if (at < 0) return [];
  const out = [];
  for (const line of d.slice(at + 'Key Details'.length).split(/\n\s*\n/)[0].split('\n')) {
    const m = /^\s*-\s*([^:\n]{1,40}):\s*(.+?)\s*$/.exec(line);
    if (m) out.push({ label: m[1].trim(), value: m[2].trim() });
  }
  return out;
}
function poundsOf(v) {
  const m = /^(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b|K\b)?\s*(lb|lbs|pounds)?\b/.exec(String(v || '').trim());
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n >= 500 && n <= 200000 ? Math.round(n) : null;
}
function hpOf(v) {
  const m = /^(\d{1,4}(?:\.\d+)?)\s*-?\s*(hp|horsepower)\b/i.exec(String(v || '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 && n <= 2000 ? n : null;
}
function statedGvwr(description) {
  const l = keyDetailLines(description).find(x => GVWR_LABEL_RE.test(x.label));
  return l ? poundsOf(l.value) : null;
}
function statedHp(row) {
  const c = hpOf(row.horsepower);
  if (c !== null) return c;
  const l = keyDetailLines(row.description).find(x => HP_LABEL_RE.test(x.label));
  return l ? hpOf(l.value) : null;
}

function cleanFilters(f) {
  const out = {};
  if (!f || typeof f !== 'object') return out;
  if (f && SORT_NAMES.includes(f.sort)) out.sort = f.sort;   // B7.2: fixed list (B7.4 adds highest_gvwr, highest_horsepower)
  for (const k of ['make', 'category', 'keyword', 'dealer', 'transmission']) {
    if (typeof f[k] === 'string' && TEXT_FILTER_RE.test(f[k].trim())) out[k] = f[k].trim();
  }
  for (const [k, lo, hi] of [['year_min', 1950, 2100], ['year_max', 1950, 2100], ['price_min', 1, 10000000], ['price_max', 1, 10000000],
    ['mileage_max', 1, 5000000], ['page', 1, SEARCH_MAX_PAGE]]) {
    const v = Number(f[k]);
    if (f[k] !== null && f[k] !== undefined && Number.isInteger(v) && v >= lo && v <= hi) out[k] = v;
  }
  return out;
}

// Every live row, paged until a short page (A2: the full eligible marketplace, no fixed row ceiling). Only the search columns.
// Order is stock then id (the unique row id), so paging is deterministic even if a stock number were duplicated.
async function allLiveRows(cfg, fetchImpl, budget, columns = SEARCH_COLUMNS) {
  const rows = [];
  for (let page = 0; page < SEARCH_MAX_PAGES; page++) {
    const batch = await rest(cfg, fetchImpl,
      `select=${columns.join(',')}&listing_state=eq.live&order=stock.asc,id.asc&limit=${SEARCH_PAGE}&offset=${page * SEARCH_PAGE}`, budget);
    rows.push(...batch);
    if (batch.length < SEARCH_PAGE) return rows;
  }
  throw new PublicDataError('public_data_too_many');
}

// B7.1: words are singularized so "trucks" matches "Truck" and "excavators" matches "Excavator".
function stem(w) { return w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w); }
// FQA R1: sizes written either way ("7x16", "7 x 16", "7ft x 16ft", "7' x 16'", "7×16") become one token "7x16" in both the
// buyer's words and the listing text, so a size search matches the listing's own size.
const DIM_RE = /(\d{1,3}(?:\.\d)?)\s*(?:ft|feet|foot|'|\u2019)?\s*[x\u00d7]\s*(\d{1,3}(?:\.\d)?)(?:\s*(?:ft|feet|foot|'|\u2019))?(?![0-9])/gi;
function normDims(s) { return String(s || '').replace(DIM_RE, (m, a, b) => ' ' + a.replace('.', 'p') + 'x' + b.replace('.', 'p') + ' '); }
function words(s) { return normDims(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 2).map(stem); }

// B7.1/B7.2 (Chief 1: generalize inventory terminology). Two small vocabularies, applied to the keyword and the category filter:
// - TERM_GROUPS: words that mean the same thing (either word finds the other).
// - EXPAND: a buyer word that should reach the words a listing actually uses (one way: "semi" reaches day cab and sleeper
//   tractors, but "sleeper" stays sleeper).
// GENERIC head words (truck, trailer...) only break ties: when a query has any specific word, a unit must match a specific word.
const TERM_GROUPS = [
  ['refrigerated', 'reefer', 'refer', 'refrigeration', 'freezer', 'frozen', 'cold'],
  ['box', 'cube', 'straight'],
  ['flatbed', 'platform', 'stake', 'flat'],
  ['dump', 'tipper', 'dumper'],
  ['wrecker', 'tow', 'rollback'],
  ['bucket', 'aerial', 'cherry'],
  ['enclosed', 'cargo'],
  ['excavator', 'trackhoe'],
  ['forklift', 'telehandler'],
  ['skid', 'skidsteer'],
  ['pickup', 'pick'],
  ['dozer', 'bulldozer'],
  ['vacuum', 'vac'],
  ['concrete', 'cement', 'mixer'],
  ['tank', 'tanker'],
].map(g => g.map(stem));
const SEMI = ['semi', 'day', 'sleeper', 'daycab'];
const EXPAND = {
  semi: SEMI, wheeler: SEMI, rig: SEMI, otr: ['sleeper'], hooklift: ['roll', 'hooklift'], lowboy: ['lowboy', 'equipment', 'rgn'],
  hotshot: ['hotshot', 'gooseneck', 'deckover', 'flatbed'], hot: ['hotshot', 'gooseneck', 'deckover', 'flatbed'], fuel: ['fuel', 'tank', 'tanker'], septic: ['septic', 'vacuum', 'tank'],
  mechanic: ['service', 'mechanic'], moving: ['box', 'cube'], delivery: ['box', 'step', 'cargo'], food: ['concession', 'food'],
  compact: ['compact', 'mini'],   // FQA R2: a "compact excavator" is listed as a Mini Excavator
  spotter: ['yard', 'spotter'], jockey: ['yard', 'spotter'], manlift: ['boom', 'scissor'], lift: ['lift', 'boom', 'scissor'],
};
const GENERIC = new Set(['truck', 'trailer', 'equipment', 'machine', 'unit', 'vehicle', 'ft', 'foot', 'feet', 'in', 'inch', 'lb', 'ton',
  // B7.3: position and build modifiers describe a feature rather than name one ("front loader", "rear PTO", "hydraulic thumb").
  'front', 'rear', 'back', 'side', 'hydraulic', 'heavy', 'duty', 'mounted', 'installed', 'equipped', 'factory'].map(stem));
const isWeak = w => GENERIC.has(w) || /^\d+$/.test(w);   // head words, units and bare numbers only break ties
// Top-level marketplace categories: a category filter naming one filters on the category column itself.
const CATEGORY_NAMES = { truck: 'trucks', trailer: 'trailers', farm: 'farm', construction: 'construction', landscape: 'landscape', landscaping: 'landscape', other: 'other' };
const TERM_OF = new Map(); TERM_GROUPS.forEach((g, i) => g.forEach(w => TERM_OF.set(w, i)));
const FILLER = new Set(['a', 'an', 'the', 'any', 'some', 'for', 'with', 'and', 'or', 'of', 'in', 'on', 'to', 'me', 'my', 'sale', 'used', 'that', 'this',
  'show', 'find', 'need', 'looking', 'up', 'shot', 'big', 'good', 'cheap', 'nice', 'best', 'all', 'you', 'have', 'got', 'do', 'what', 'which', '18'].map(stem));
// FQA R2: size-class words. Optional when the unit's type matched: the listing may simply not state the size class.
const SIZE_WORDS = new Set(['mini', 'compact', 'small', 'micro'].map(stem));
const SIZE_PREFIX_RE = /^(mini|compact|small|micro)[ -]+/;
function termConcept(w) {
  if (EXPAND[w]) return new Set(EXPAND[w].map(stem));
  return TERM_OF.has(w) ? new Set(TERM_GROUPS[TERM_OF.get(w)]) : new Set([w]);
}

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
  const useSeen = new Set(), termSeen = new Set();
  for (const w of ws) {
    if (used.has(w) || FILLER.has(w)) continue;
    const use = USE_WORDS[w];
    if (use) { if (!useSeen.has(use)) { useSeen.add(use); concepts.push(new Set(USE_BODIES[use])); } continue; }
    const key = EXPAND[w] ? 'x:' + EXPAND[w].join() : (TERM_OF.has(w) ? 't:' + TERM_OF.get(w) : 'w:' + w);
    if (termSeen.has(key)) continue;
    termSeen.add(key);
    const c = termConcept(w);
    if (isWeak(w)) c.generic = true;
    if (w === 'truck' || w === 'trailer') c.head = true;   // decides the kind of unit in a category filter
    concepts.push(c);
  }
  return concepts;
}

function typesOf(rows) {
  const m = new Map();
  for (const r of rows) if (isLive(r) && r.subcategory) m.set(r.subcategory, (m.get(r.subcategory) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

// B7.1: transmission as published ("Automatic", "Allison Automatic with PTO Gear", "Eaton Fuller Manual", "Manual - 9-speed").
// Anything else (blank, "Gear", "Hydrostatic") is unknown and never guessed.
function transmissionKind(v) {
  const t = String(v || '').toLowerCase();
  if (/auto|allison/.test(t)) return 'automatic';
  if (/manual|eaton|fuller|standard/.test(t)) return 'manual';
  return null;
}

// Up to 5 matching live, priced units from the whole marketplace (A2/B3). Filtering, keyword matching and ordering happen
// here on parsed values (the public price, year and mileage columns are text). Keyword concepts (plain words, or a buyer's
// use expanded to suitable body words — B2) are matched against make, model, trim, category and subcategory; units matching
// more concepts rank first, then lower price. Results are compact.
const MAKE_ALIASES = { chevy: 'chevrolet', cat: 'caterpillar', deere: 'john deere', jd: 'john deere', ih: 'international', navistar: 'international',
  freightliner: 'freightliner', pete: 'peterbilt', kw: 'kenworth', vw: 'volkswagen', mercedes: 'mercedes-benz', gm: 'gmc', nh: 'new holland' };
function makeMatches(rowMake, want) {
  const r = String(rowMake || '').toLowerCase().trim();
  const w = String(want || '').toLowerCase().trim();
  const a = MAKE_ALIASES[w] || w;
  return !!r && (r === a || r.includes(a) || (r.length >= 3 && a.includes(r)));
}

// B7: dealer filter by seller name, distinctive word or stock prefix (resolved through the approved seller list).
function dealerPrefix(name) {
  const s = require('./knowledge').findSeller(name);
  return s ? s.prefix : null;
}

// B7.3 (Chief 1, D5): equipment features, attachments and body configurations are discoverable from each live listing's
// structured Key Details ("- Loader: Kubota LA211 with bucket", "- Liftgate: 3,500 lb tuck-under", "- Rear PTO: 540 RPM").
// Only those label: value lines are read (never free description prose). Identity, mileage/hours, condition, history and
// warranty lines are not features. A line whose value says the item is absent, optional, add-on, future or merely compatible
// is NOT an installed feature and is never matched.
const SEARCH_READ_COLUMNS = SEARCH_COLUMNS.concat(['description']);   // the description is read only to extract Key Details lines
const FEATURE_SKIP = new Set(['stock #', 'stock', 'vin', 'serial #', 'serial', 'year', 'make', 'model', 'mileage', 'hours', 'hours shown',
  'condition', 'seller history', 'warranty', 'price', 'location', 'title', 'dealer', 'seller',
  // parts and attachments: what a part came off or fits is not a feature of the listing itself
  'removed from', 'fits', 'fitment', 'compatibility', 'compatible with', 'application', 'applications', 'used on']);
const FEATURE_ABSENT_RE = /^\s*(no|none|n\/?a|not\b|without|missing|removed|absent|unknown|not stated)\b/i;
const FEATURE_NOT_INSTALLED_RE = /\b(not (installed|included|equipped|fitted|present)|can be (added|installed|fitted)|optional|option available|available (at|for) (extra|additional)|add-?on available|for future|prewired|pre-wired|wired and braced|compatible with|ready for|provision for|sold separately)\b/i;
const FEATURE_LINE_MAX = 140;
// Words that name a feature only in a type name, never in an equipment line ("Cold A/C" is not refrigeration).
const FEATURE_STOP = new Set(['cold', 'air', 'power', 'light', 'new', 'used'].map(w => w));
function keyDetailFeatures(description) {
  const d = String(description || '');
  const at = d.indexOf('Key Details');
  if (at < 0) return [];
  const block = d.slice(at + 'Key Details'.length).split(/\n\s*\n/)[0];
  const out = [];
  for (const line of block.split('\n')) {
    const m = /^\s*-\s*([^:\n]{1,40}):\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const label = m[1].trim(), value = m[2].trim();
    if (FEATURE_SKIP.has(label.toLowerCase())) continue;
    if (FEATURE_ABSENT_RE.test(value) || FEATURE_NOT_INSTALLED_RE.test(value)) continue;
    out.push({ text: (label + ': ' + value).slice(0, FEATURE_LINE_MAX), words: new Set(words(label + ' ' + value)) });
  }
  return out;
}

const SEARCH_SCOPE = 'Every live listing: type, make, model, body/trim, transmission, and the installed equipment lines of each listing\'s Key Details. Details written only in description prose are not searched.';
function limitedOut(f, price, year, miles) {
  return (f.year_min && !(year >= f.year_min)) || (f.year_max && !(year !== null && year <= f.year_max)) ||
    (f.price_min && price < f.price_min) || (f.price_max && price > f.price_max) || (f.mileage_max && !(miles !== null && miles <= f.mileage_max));
}

// B7.3 (Chief 1, D1): "tractor" means two different things on this marketplace. A highway (semi) tractor is a Trucks listing
// (Day Cab Tractor); a farm or lawn tractor is a Farm/Landscape listing. Context words decide which one the buyer means; with
// no context, both stay in and the result says how many of each, so Torque Talk can ask.
const SEMI_CONTEXT = new Set(['semi', 'day', 'daycab', 'sleeper', 'highway', 'otr', 'wheeler', 'rig', 'cdl', 'fifth', 'reefer', 'van', 'freight', 'haul', 'hauling', 'trucking', 'road', 'owner', 'operator', 'regional', 'linehaul'].map(stem));
const FARM_CONTEXT = new Set(['farm', 'acre', 'hay', 'bale', 'pasture', 'pto', 'loader', 'cutter', 'bush', 'hog', 'mower', 'mowing', 'garden', 'lawn', 'compact', 'utility', 'subcompact', 'implement', 'plow', 'disk', 'tiller', 'field', 'cattle', 'barn'].map(stem));
function tractorSense(text) {
  const ws = words(text);
  if (!ws.includes('tractor')) return null;
  const semi = ws.some(w => SEMI_CONTEXT.has(w)), farm = ws.some(w => FARM_CONTEXT.has(w));
  return semi && !farm ? 'highway' : farm && !semi ? 'farm' : 'ambiguous';
}

async function searchInventory(cfg, fetchImpl, filters, budget) {
  const f = cleanFilters(filters);
  const lc = v => String(v || '').toLowerCase();
  let prefix = null;
  if (f.dealer) {
    prefix = dealerPrefix(f.dealer);
    if (!prefix) return { filters: f, total_matches: 0, results: [], note: 'dealer_not_found' };
  }
  const allRowsCache = await allLiveRows(cfg, fetchImpl, budget, SEARCH_READ_COLUMNS);
  // FQA R9: a keyword that IS a listed type name ("service truck", "dump trucks") is treated as that type (as a category of the
  // same name already is, B7.4 item 5), so other types found only through a Key Details line are not counted as that type
  // ("21 service-truck listings" counted a bucket, box, tanker and fire truck).
  if (f.keyword && !f.category && tractorSense(f.keyword) !== 'ambiguous') {   // "tractor" alone stays ambiguous (semi or farm)
    const kwKey = words(f.keyword).filter(w => !FILLER.has(w)).join(' ');
    const typeName = allRowsCache.find(r => isLive(r) && r.subcategory && words(r.subcategory).join(' ') === kwKey);
    if (typeName) { f.category = typeName.subcategory; delete f.keyword; }
  }
  const kw = f.keyword ? keywordConcepts(f.keyword) : [];
  const page = f.page || 1;
  const wantTrans = f.transmission ? (/auto/i.test(f.transmission) ? 'automatic' : (/manual|stick|standard/i.test(f.transmission) ? 'manual' : null)) : null;
  // B7.1: the category filter uses the same terminology (e.g. "reefer truck" finds the Refrigerated Truck subtype).
  const catAll = f.category ? keywordConcepts(f.category) : [];
  const catSpecific = catAll.filter(c => !c.generic || c.head);
  const catWords = f.category ? words(f.category).filter(w => !FILLER.has(w)) : [];
  // B7.4 (item 5): a category that IS a listed type name ("Equipment Trailer") filters on that type (type or body) only. The
  // word-concept fallback below is for buyer wording that is not a type name ("reefer", "reefer truck"); before B7.4 it also ran
  // for exact type names, so "Equipment Trailer" matched every trailer through its head word (82 units under $7,500, not 13).
  // Before B7.4, "Equipment Trailer", "Landscape Trailer" and "Landscape Truck" were read as a top-level category (all their words
  // are category or head words). A single top-level word ("Trailers", "Farm", "Other") still means the top-level category.
  const catKey = lc(f.category).replace(/s$/, '');
  const catExact = !!f.category && allRowsCache.some(r => isLive(r) && lc(r.subcategory).replace(/s$/, '') === catKey);
  // FQA R2 (B7.4 H2): a size-class type ("Mini Excavator", "Compact Excavator") also reaches units listed under the broader type
  // ("Excavator"); they are flagged size_not_stated and ranked after the exact type, because the listing does not state the class.
  const sizeBase = (() => { const m = catKey.match(SIZE_PREFIX_RE); return m ? catKey.slice(m[0].length) : null; })();
  const catTop = (!catExact || catWords.length === 1) && catWords.length && catWords.every(w => CATEGORY_NAMES[w] || GENERIC.has(w)) && catWords.some(w => CATEGORY_NAMES[w])
    ? CATEGORY_NAMES[catWords.find(w => CATEGORY_NAMES[w])] : null;
  // B7.3 D1: semi vs farm tractor, from the buyer's own words in the keyword and category.
  const sense = tractorSense([f.keyword, f.category].filter(Boolean).join(' '));
  const isHighwayRow = r => lc(r.category) === 'trucks';
  const isFarmRow = r => ['farm', 'landscape'].includes(lc(r.category));
  const specific = kw.filter(c => !c.generic), generic = kw.filter(c => c.generic);
  const cand = [];
  for (const r of allRowsCache) {
    if (!isLive(r)) continue;
    if (sense === 'highway' && isFarmRow(r)) continue;
    if (sense === 'farm' && isHighwayRow(r)) continue;
    const price = parsePrice(r.price);
    const year = parseCount(String(r.year == null ? '' : r.year));
    const miles = parseCount(r.mileage);
    let sizeAdj = false;
    if (prefix && !String(r.stock || '').toUpperCase().startsWith(prefix + '-')) continue;
    if (f.make && !makeMatches(r.make, f.make)) continue;
    if (catTop) { if (lc(r.category) !== catTop) continue; }
    else if (catExact) {
      // The listed type, or a unit whose body is that type (a Refrigerated Truck with a Box Truck body; Mini Excavator for Excavator).
      if (![r.subcategory, r.trim].some(v => lc(v).includes(catKey))) {
        if (!(sizeBase && lc(r.subcategory).replace(/s$/, '') === sizeBase)) continue;
        sizeAdj = true;
      }
    } else if (f.category && !lc(r.category).includes(lc(f.category)) && !lc(r.subcategory).includes(lc(f.category))) {
      const typeWords = new Set(words([r.category, r.subcategory, r.trim].join(' ')));
      const need = catSpecific.length ? catSpecific : catAll;
      if (!need.length || !need.every(c => [...c].some(w => typeWords.has(w)))) continue;
    }
    let score = 0, feature, full = true, headMiss = false;
    if (kw.length) {
      const hay = new Set(words([r.make, r.model, r.trim, r.category, r.subcategory].join(' ')));
      // B7.2: model numbers written either way ("F550" / "F-550 SD", "T880"): a query word with a digit also matches the
      // model or trim with punctuation removed.
      const compact = (lc(r.model) + ' ' + lc(r.trim)).replace(/[^a-z0-9 ]/g, '').split(' ').concat([lc(r.model).replace(/[^a-z0-9]/g, '')]);
      const hit = c => [...c].some(w => hay.has(w) || (/\d/.test(w) && /[a-z]/.test(w) && w.length >= 3 && compact.some(t => t.startsWith(w))));
      // B7.3 D5: a specific word not found in the unit's type, make, model or body can be found in an installed Key Details
      // feature line. Feature matches rank below type matches and carry the matching line as evidence. A head word the buyer
      // used (truck, trailer) must still match the unit's type for a feature-only match (a loader's "bucket" is not a bucket truck).
      const feats = keyDetailFeatures(r.description);
      const featHit = c => feats.find(x => [...c].some(w => !FEATURE_STOP.has(w) && x.words.has(w)));
      const typeHits = specific.filter(hit);
      const featHits = specific.filter(c => !hit(c) && featHit(c));
      // FQA R2: "mini/compact/small excavator" also finds a unit listed as "Excavator" (size class not stated on the listing).
      const sizeMiss = specific.filter(c => !hit(c) && !featHit(c));
      if (typeHits.length && sizeMiss.length && sizeMiss.every(c => [...c].every(w => SIZE_WORDS.has(w)))) {
        sizeAdj = true; sizeMiss.forEach(c => typeHits.push(c));
      }
      if (specific.length ? typeHits.length + featHits.length === 0 : !generic.some(hit)) continue;
      if (!typeHits.length && featHits.length && kw.some(c => c.head && !hit(c))) continue;
      if (featHits.length) feature = featHit(featHits[0]).text;
      full = typeHits.length + featHits.length === specific.length;
      headMiss = kw.some(c => c.head && !hit(c));   // FQA R5: the buyer said truck/trailer and this unit's type is not one
      score = typeHits.length * 10 + featHits.length * 6 + generic.filter(hit).length - (sizeAdj ? 5 : 0);
    }
    if (sizeAdj && !kw.length) score -= 5;
    cand.push({ r, sizeAdj, headMiss, price, year, miles, hours: parseCount(r.hours), score, feature, full, trans: transmissionKind(r.transmission),
      out: limitedOut(f, price, year, miles), gvwr: statedGvwr(r.description), hp: statedHp(r) });
  }
  // B7.3: when the buyer combined requirements ("tractor with a loader", "service truck with a crane"), only units meeting every
  // one are counted, if any exist; otherwise the closest partial matches are shown and flagged as partial.
  // FQA R2: the size flag is only meaningful when some unit states the size class (the exact type, e.g. Mini Excavator). If none
  // does, the size word is simply not stated anywhere: no flag and no rank penalty.
  if (!cand.some(x => !x.sizeAdj && x.full)) for (const x of cand) if (x.sizeAdj) { x.sizeAdj = false; x.score += 5; }
  // FQA R5: "dump truck" counted 27 dump trailers (44 "matches", 12 trucks). When the buyer named the kind of unit (truck or
  // trailer) and some units of that kind match, units of the other kind are not counted.
  if (cand.some(x => x.full && !x.headMiss)) for (let i = cand.length - 1; i >= 0; i--) if (cand[i].headMiss) cand.splice(i, 1);
  const anyFull = cand.some(x => x.full);
  const pool = anyFull ? cand.filter(x => x.full) : cand;
  const partial = specific.length > 1 && !anyFull && pool.length > 0;
  let transUnknown = 0;
  const transOk = x => !wantTrans || x.trans === wantTrans;
  for (const x of pool) if (wantTrans && x.trans === null && !x.out) transUnknown++;
  const scored = pool.filter(x => transOk(x) && !x.out);
  const withoutLimits = pool.filter(transOk).length;
  const limited = !!(f.price_min || f.price_max || f.year_min || f.year_max || f.mileage_max);
  const featureOnly = scored.filter(x => x.feature && x.score < 10).length;
  const tractorKinds = { highway: scored.filter(x => isHighwayRow(x.r)).length, farm_or_lawn: scored.filter(x => isFarmRow(x.r)).length };
  // B7.2: sort (default lowest price). Units without the sort value go last, never guessed.
  const nz = (v, dir) => (v === null || v === undefined ? Infinity : dir * v);
  const SORTS = { price_low: x => x.price, price_high: x => -x.price, newest: x => nz(x.year, -1), lowest_miles: x => nz(x.miles, 1),
    lowest_hours: x => nz(x.hours, 1), highest_gvwr: x => nz(x.gvwr, -1), highest_horsepower: x => nz(x.hp, -1) };
  const key = SORTS[f.sort] || SORTS.price_low;
  scored.sort((a, b) => (b.score - a.score) || (key(a) - key(b)) || (a.price - b.price) || String(a.r.stock).localeCompare(String(b.r.stock)));
  const start = (page - 1) * SEARCH_RESULTS;
  const results = scored.slice(start, start + SEARCH_RESULTS).map(({ r, sizeAdj, price, year, miles, feature, gvwr, hp }) => {
    const o = { stock: r.stock, year, make: r.make || undefined, model: r.model || undefined,
      type: r.subcategory || undefined, body: r.trim && r.trim !== r.subcategory ? r.trim : undefined, price, miles: miles === null ? undefined : miles,
      hours: parseCount(r.hours) === null ? undefined : parseCount(r.hours), transmission: transmissionKind(r.transmission) || undefined,
      seller: r.dealer || undefined, loc: [r.public_city, r.public_state].filter(Boolean).join(', ') || undefined,
      matched_feature: feature || undefined, gvwr_lb: gvwr === null ? undefined : gvwr, hp: hp === null ? undefined : hp,
      size_not_stated: sizeAdj ? true : undefined };
    for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null) delete o[k];
    return o;
  });
  const out = { filters: f, total_matches: scored.length, page, shown: results.length, has_more: start + results.length < scored.length, results,
    search_scope: SEARCH_SCOPE };
  if (featureOnly) out.matched_by_feature_line = featureOnly;   // of total_matches, found only in an installed Key Details line
  if (limited && !scored.length) out.matches_without_price_year_mileage_limits = withoutLimits;
  if (sense === 'ambiguous' && scored.length) out.tractor_kinds = tractorKinds;
  if (partial) out.partial_match = true;   // no listing meets every requirement; these meet some of them
  if (sense === 'highway' || sense === 'farm') out.tractor_sense = sense;
  if (wantTrans) out.transmission_not_stated = transUnknown;
  // B7.4: how many matching units do not state the value a comparative sort ranks by (they are listed after those that do).
  const SORT_FIELD = { highest_gvwr: 'gvwr', highest_horsepower: 'hp', lowest_hours: 'hours', lowest_miles: 'miles', newest: 'year' };
  if (SORT_FIELD[f.sort]) out.sort_value_not_stated = scored.filter(x => x[SORT_FIELD[f.sort]] === null || x[SORT_FIELD[f.sort]] === undefined).length;   // matched everything else but the listing does not state it
  // B7.2: nothing matched → the listed type names, so Torque Talk can search again with the marketplace's own words.
  if (!scored.length && (f.keyword || f.category)) out.listed_types = typesOf(allRowsCache).slice(0, LISTED_TYPES_MAX);
  return out;
}

// B7: live numbers for one seller (by stock prefix) from the same public rows: unit count, most-listed types and makes,
// price range, the seller's Torque Hub buyer line and listed city.
async function sellerLive(cfg, fetchImpl, prefix, budget) {
  const rows = (await allLiveRows(cfg, fetchImpl, budget)).filter(r => isLive(r) && String(r.stock || '').toUpperCase().startsWith(prefix + '-'));
  const top = (key) => {
    const m = new Map();
    for (const r of rows) { const v = String(r[key] || '').trim(); if (v) m.set(v, (m.get(v) || 0) + 1); }
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6).map(([name, count]) => ({ name, count }));
  };
  const prices = rows.map(r => parsePrice(r.price)).filter(p => p !== null);
  const phone = top('cta_phone')[0];
  const city = top('public_city')[0], st = top('public_state')[0];
  return { live_units: rows.length, top_types: top('subcategory'), top_makes: top('make'),
    lowest_price: prices.length ? Math.min(...prices) : undefined, highest_price: prices.length ? Math.max(...prices) : undefined,
    torque_hub_phone: phone ? phone.name : undefined, listed_location: city ? [city.name, st && st.name].filter(Boolean).join(', ') : undefined };
}

// B7: every phone number on a live listing (the approved Torque Hub buyer lines), digits only. Used by the output check: a
// reply may contain a phone number only if it is one of these.
async function livePhones(cfg, fetchImpl, budget) {
  const rows = await allLiveRows(cfg, fetchImpl, budget);   // paged: the whole live marketplace
  const s = new Set();
  for (const r of rows) for (const v of [r.cta_phone]) { const d = String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); if (d.length === 10) s.add(d); }
  return s;
}

module.exports = { statedGvwr, statedHp, SORT_NAMES, keyDetailFeatures, tractorSense, SEARCH_READ_COLUMNS, PUBLIC_DATA_TIMEOUT_MS, WALK_TEXT_MAX, PUBLIC_CONTRACT, LISTING_COLUMNS, SEARCH_COLUMNS, STOCK_RE, DESCRIPTION_MAX, getListing, searchInventory, keywordConcepts, USE_BODIES, walkaroundOf,
  sellerLive, livePhones, makeMatches, SEARCH_RESULTS, transmissionKind, TERM_GROUPS,
  cleanFilters, parsePrice, parseCount, PublicDataError };
