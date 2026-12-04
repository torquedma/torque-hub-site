'use strict';
// B7: Torque Hub Knowledge Library (approved PUBLIC-SAFE files only), built into knowledge-data.json by
// tools/build-torque-talk-knowledge.js. Standards (Buyer IQ, Editorial, Business, Finance education) go into the instructions;
// buying guides and seller profiles are looked up per question so they are not resent on every call.
const K = require('./knowledge-data.json');

const norm = s => String(s || '').toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9&' -]+/g, ' ').replace(/\s+/g, ' ').trim();

// One buying guide: the cross-category spine plus the matching section(s). Unknown type → not_covered (the library does not
// extend its guides to other types).
function buyingGuide(category) {
  const q = norm(category).replace(/s$/, '');
  if (!q) return { status: 'not_covered' };
  let target = K.guide_aliases[q] || K.guide_aliases[q.replace(/ trailer$| truck$/, '')];
  let hits = target ? K.guides.filter(g => g.title.startsWith(target)) : [];
  if (!hits.length) hits = K.guides.filter(g => { const t = norm(g.title.replace(/\s*\(.*$/, '')); return t === q || t.includes(q) || (q.includes(t) && t.length >= 5); });
  if (!hits.length) return { status: 'not_covered', covered_types: K.guides.map(g => g.title.replace(/\s*\(.*$/, '')) };
  return { status: 'ok', note: K.guide_intro, across_every_category: K.spine, guides: hits.slice(0, 2).map(g => ({ type: g.title, group: g.group, guide: g.text })) };
}

// A seller by name, stock prefix or a distinctive word ("DeBary", "HGR", "Joe's", "MPX").
function findSeller(name) {
  const q = norm(name);
  if (!q) return null;
  const up = String(name || '').trim().toUpperCase();
  const byPrefix = K.sellers.find(s => s.prefix === up || up.startsWith(s.prefix + '-'));
  if (byPrefix) return byPrefix;
  const stop = new Set(['the', 'and', 'sales', 'service', 'truck', 'trucks', 'trailer', 'trailers', 'equipment', 'inc', 'llc', 'co', '&', 'motors', 'repair']);
  const sig = s => norm(s).split(' ').filter(w => w.length >= 3 && !stop.has(w));
  const qw = sig(q);
  let best = null, bestScore = 0;
  for (const s of K.sellers) {
    const n = norm(s.name);
    let score = n === q ? 100 : (n.includes(q) && q.length >= 4 ? 50 : 0);
    const sw = sig(s.name);
    score += qw.filter(w => sw.some(x => x === w || x.startsWith(w) || w.startsWith(x))).length * 10;
    if (score > bestScore) { best = s; bestScore = score; }
  }
  return bestScore >= 10 ? best : null;
}

function sellerProfile(name) {
  const s = findSeller(name);
  if (!s) return { status: 'not_found', sellers: K.sellers.map(x => x.name) };
  return { status: 'ok', name: s.name, stock_prefix: s.prefix, about: s.about, location: s.location, hours: s.hours };
}

function instructionsBlock() {
  return [
    'TORQUE HUB KNOWLEDGE (approved; use it naturally, never recite it):',
    'About Torque Hub:\n' + K.business,
    'Financing education (approved):\n' + K.finance + '\nExplain this in plain words when asked about financing. Never quote or estimate a rate, payment, term, down payment amount or approval chance, and never say who qualifies; the buyer gets those from the financing partner through the Get Pre-Approved button on the unit page.',
    'How Torque Hub describes a unit (Buyer IQ):\n' + K.buyer_standard,
    'How Torque Hub listings read (Editorial):\n' + K.editorial,
    'Seller knowledge: get_seller returns a seller\'s approved profile (what they are, location, hours) with live inventory numbers and the seller\'s Torque Hub buyer phone line. ' + K.dealer_rules.replace(/\n/g, ' '),
    'Buying guides: get_buying_guide returns Torque Hub\'s category guide (what decides fit, condition points, the questions serious buyers ask). It is general category knowledge, never a fact about a specific unit.',
  ].join('\n\n');
}

module.exports = { buyingGuide, sellerProfile, findSeller, instructionsBlock, K };
