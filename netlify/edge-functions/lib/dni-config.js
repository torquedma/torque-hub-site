// netlify/edge-functions/lib/dni-config.js
// ATC DNI P2 (Chief 2 Security7c ruling ACCEPT QUALIFIED, 2026-12-04; SITE REQUIREMENTS v1 R-1..R-11).
//
// Runtime kill switch: one row per dealer in public.site_dni_config (dealer_key, enabled, campaign_key), read by the
// vehicle edge function on EVERY eligible request with no caching. Switching OFF is one SQL update (no code change,
// build or deploy). Anything other than exactly one row with enabled === true and a well-formed campaign key is OFF:
// missing table, missing row, network error, timeout, non-200, malformed JSON, enabled null/"true"/1, bad key.
//
// Scope is fixed in code (the flag can only turn DNI on where this file already allows it):
//   - ATC only: stock prefix ATC-, dealer-scope tracking, governed cta_phone equal to ATC's static tracking Number
//     (+1 910-490-2596, Retreaver Number 5107839 / Buyer 67476). If the governed number ever changes, DNI is OFF.
//   - live listings only (listing_state === 'live' and sold !== true).
//   - never another dealer, a private-party unit (unit/seller scope), Davenport or Dick Smith (tracking OFF), or a sold
//     / no-longer-listed page.
// The static number stays authoritative everywhere the edge writes it (HTML, JSON-LD, meta, __VDP_UNIT__); DNI only
// ever changes the two visible call CTAs in the browser, after a valid lease (js/dni-atc.js).

export const DNI_DEALERS = Object.freeze({
  ATC: Object.freeze({ stockPrefix: 'ATC-', staticTel: '9104902596', dealerName: 'Auto Connection 210 LLC' }),
});
export const DNI_CONFIG_TABLE = 'site_dni_config';
export const DNI_CONFIG_TIMEOUT_MS = 800;
export const DNI_SCRIPT_PATH = '/js/dni-atc.js';
const CAMPAIGN_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

const digits = (v) => String(v ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

// Which DNI dealer (if any) this public row could ever use. Pure; no I/O.
export function dniDealerFor(unit) {
  if (!unit || typeof unit !== 'object') return null;
  if (unit.listing_state !== 'live' || unit.sold === true) return null;
  if (unit.tracking_scope !== 'dealer') return null;   // private-party rows are unit/seller scope
  for (const [key, d] of Object.entries(DNI_DEALERS)) {
    if (!String(unit.stock || '').toUpperCase().startsWith(d.stockPrefix)) continue;
    if (unit.dealer !== d.dealerName) return null;
    if (digits(unit.cta_phone) !== d.staticTel) return null;   // governed static tracking Number must be ATC's
    return key;
  }
  return null;
}

// Reads the runtime flag. Returns { on: true, key } or { on: false, reason }. Never throws.
export async function readDniConfig(dealerKey, { supabaseUrl, headers, fetchImpl = fetch, timeoutMs = DNI_CONFIG_TIMEOUT_MS } = {}) {
  if (!DNI_DEALERS[dealerKey]) return { on: false, reason: 'not_eligible' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const url = `${supabaseUrl}/rest/v1/${DNI_CONFIG_TABLE}?dealer_key=eq.${encodeURIComponent(dealerKey)}&select=dealer_key,enabled,campaign_key&limit=2`;
    const res = await fetchImpl(url, { headers, cache: 'no-store', signal: ctl.signal });
    if (!res || !res.ok) return { on: false, reason: 'config_status' };
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length !== 1) return { on: false, reason: 'config_rows' };
    const r = rows[0];
    if (!r || r.dealer_key !== dealerKey || r.enabled !== true) return { on: false, reason: 'flag_off' };
    if (typeof r.campaign_key !== 'string' || !CAMPAIGN_KEY_RE.test(r.campaign_key)) return { on: false, reason: 'config_key' };
    return { on: true, key: r.campaign_key };
  } catch (e) {
    return { on: false, reason: ctl.signal.aborted ? 'config_timeout' : 'config_error' };
  } finally {
    clearTimeout(timer);
  }
}

// The two tags inserted before </head> when DNI is ON for this request (nothing at all when OFF).
// The browser module re-reads the flag itself before loading Retreaver.js and again before swapping a CTA, so a page
// restored from the browser's history cache cannot lease or swap after the flag was turned OFF.
export function dniInjection({ dealerKey, stock, campaignKey, supabaseUrl, anonKey }, safeJson) {
  const d = DNI_DEALERS[dealerKey];
  const cfg = {
    v: 1, dealer: dealerKey, stock: String(stock), key: campaignKey, staticTel: d.staticTel,
    flagUrl: `${supabaseUrl}/rest/v1/${DNI_CONFIG_TABLE}?dealer_key=eq.${encodeURIComponent(dealerKey)}&select=enabled&limit=2`,
    anon: anonKey,
  };
  return `<script>window.__VDP_DNI__=${safeJson(cfg)};</script>\n<script async src="${DNI_SCRIPT_PATH}"></script>`;
}
