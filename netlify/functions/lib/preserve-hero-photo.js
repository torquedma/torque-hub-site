'use strict';
// preserve-hero-photo.js - HERO-PHOTO-KEEP-001 (Chief Sam 1 DeBary hero durability ruling, 2026-12-03; Fresh -926 §2).
// Ported from ADMIN HGR-PHOTO-ORDER-001 (lib/preserve-photo-order.js, HST -324): same conservative rules -
// membership always equals the feed, the feed's photo objects are returned (fresh metadata), and duplicate or
// keyless feed entries fall back to the feed order unchanged. Difference: only the HERO is kept, not the whole
// order, so the rest of the gallery keeps following the dealer's feed.
//
// On a feed update of an existing row: if the stored hero (stored[0]) is still in the incoming gallery, it is
// moved to the front and every other incoming photo keeps its incoming order. If the stored hero is gone (the
// dealer withdrew it), the incoming order is used unchanged (the feed's own hero rule applies).
//
// Identity is stable, not positional and not the raw URL string: a Sandhills img.axd photo is its `id` parameter;
// any other URL is its scheme+host+path with the query and fragment removed (Overfuel serves the same photo with
// a changing ?v= cache parameter).
function photoKey(p) {
  const u = (p && typeof p === 'object') ? p.url : p;
  if (typeof u !== 'string' || u.trim() === '') return null;
  const s = u.trim();
  const sh = /^https?:\/\/media\.sandhills\.com\/img\.axd\?(?:.*&)?id=(\d+)(?:&|$)/i.exec(s);
  if (sh) return 'sandhills:' + sh[1];
  const cut = s.search(/[?#]/);
  return cut === -1 ? s : s.slice(0, cut);
}

function preserveSelectedHero(stored, incoming) {
  if (!Array.isArray(incoming) || incoming.length < 2) return incoming;
  if (!Array.isArray(stored) || stored.length === 0) return incoming;
  const heroKey = photoKey(stored[0]);
  if (!heroKey) return incoming;
  const seen = new Set();
  let idx = -1;
  for (let i = 0; i < incoming.length; i++) {
    const k = photoKey(incoming[i]);
    if (!k || seen.has(k)) return incoming; // keyless or duplicate feed entries: feed order unchanged
    seen.add(k);
    if (k === heroKey) idx = i;
  }
  if (idx <= 0) return incoming; // hero withdrawn by the source (fallback), or already first
  return [incoming[idx]].concat(incoming.slice(0, idx), incoming.slice(idx + 1));
}

module.exports = { preserveSelectedHero, photoKey };
