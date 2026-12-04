#!/usr/bin/env node
'use strict';
// B7: builds netlify/functions/torque-talk/knowledge-data.json from the approved PUBLIC-SAFE Torque Hub Knowledge Library files
// in knowledge/torque-talk/ (one source of truth: those files). Run: node tools/build-torque-talk-knowledge.js
// The test torque-talk-b7 rebuilds in memory and requires the committed JSON to be identical.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'knowledge', 'torque-talk');
const OUT = path.join(__dirname, '..', 'netlify', 'functions', 'torque-talk', 'knowledge-data.json');

// Inventory subcategory (as published on Torque Hub) → buying-guide section title prefix. Only sections the library covers.
const GUIDE_ALIASES = {
  'compact track loader': 'Compact Track Loader', 'ctl': 'Compact Track Loader', 'track loader': 'Compact Track Loader',
  'skid steer': 'Skid Steer', 'mini excavator': 'Mini Excavator', 'excavator': 'Excavator', 'wheel loader': 'Wheel Loader',
  'backhoe': 'Backhoe', 'loader backhoe': 'Backhoe',
  'forklift': 'Forklift', 'telehandler': 'Forklift — Rough-Terrain', 'warehouse forklift': 'Forklift — Warehouse',
  'dump truck': 'Dump Truck', 'grain dump truck': 'Dump Truck', 'roll-off': 'Roll-Off Truck', 'roll off': 'Roll-Off Truck',
  'roll-off truck': 'Roll-Off Truck', 'hooklift': 'Roll-Off Truck', 'service truck': 'Service / Mechanic Truck',
  'mechanic truck': 'Service / Mechanic Truck', 'box truck': 'Box Truck', 'refrigerated truck': 'Box Truck', 'reefer truck': 'Box Truck',
  'cube truck': 'Box Truck', 'day cab tractor': 'Day Cab Tractor', 'day cab': 'Day Cab Tractor', 'semi truck': 'Day Cab Tractor',
  'sleeper tractor': 'Sleeper Tractor', 'sleeper': 'Sleeper Tractor', 'bucket truck': 'Bucket Truck', 'boom truck': 'Bucket Truck',
  'cab & chassis': 'Cab & Chassis', 'cab and chassis': 'Cab & Chassis', 'chassis': 'Cab & Chassis', 'flatbed truck': 'Flatbed Truck',
  'truck body': 'Truck Body',
  'dump trailer': 'Dump Trailer', 'flatbed trailer': 'Flatbed Trailer', 'gooseneck trailer': 'Gooseneck Trailer', 'gooseneck': 'Gooseneck Trailer',
  'equipment trailer': 'Equipment Trailer', 'lowboy': 'Equipment Trailer', 'tilt trailer': 'Equipment Trailer', 'deckover trailer': 'Equipment Trailer',
  'enclosed trailer': 'Enclosed (Cargo) Trailer', 'cargo trailer': 'Enclosed (Cargo) Trailer', 'race trailer': 'Enclosed (Cargo) Trailer',
  'reefer trailer': 'Reefer Trailer', 'refrigerated trailer': 'Reefer Trailer', 'car hauler trailer': 'Car Hauler Trailer', 'car hauler': 'Car Hauler Trailer',
  'utility trailer': 'Utility Trailer', 'landscape trailer': 'Utility Trailer',
  'tractor': 'Agricultural Tractor', 'farm tractor': 'Agricultural Tractor', 'agricultural tractor': 'Agricultural Tractor',
  'rotary cutter': 'Rotary Cutter', 'bush hog': 'Rotary Cutter', 'batwing': 'Rotary Cutter', 'baler': 'Baler',
};

function body(md) { return md.split('\n').slice(1).join('\n').replace(/\nEND\.\s*$/, '').trim(); }

function build() {
  const files = fs.readdirSync(DIR).filter(f => /^PUB-.*\.md$/.test(f)).sort();
  const src = {}; const sources = [];
  for (const f of files) {
    const md = fs.readFileSync(path.join(DIR, f), 'utf8');
    if (!/TIER: PUBLIC-SAFE/.test(md.split('\n')[0])) throw new Error(`${f}: line 1 is not TIER: PUBLIC-SAFE`);
    src[f.replace(/^PUB-|\.md$/g, '')] = md;
    sources.push({ file: f, sha256: crypto.createHash('sha256').update(md).digest('hex') });
  }
  const need = k => { const key = Object.keys(src).find(x => x.startsWith(k)); if (!key) throw new Error('missing ' + k); return src[key]; };

  // Industry IQ → spine + one entry per ### section.
  const ind = need('INDUSTRY-IQ-01');
  const lines = ind.split('\n');
  let group = null, cur = null; const guides = []; let spine = [], inSpine = false;
  for (const l of lines) {
    if (/^## /.test(l)) { group = l.slice(3).trim(); inSpine = group === 'Across every category'; cur = null; continue; }
    if (/^### /.test(l)) { cur = { title: l.slice(4).trim(), group, text: [] }; guides.push(cur); continue; }
    if (/^END\.\s*$/.test(l)) break;
    if (inSpine) spine.push(l); else if (cur) cur.text.push(l);
  }
  const intro = lines.slice(lines.findIndex(l => /^# /.test(l)) + 1, lines.findIndex(l => /^## /.test(l))).join('\n').trim();
  const guideOut = guides.map(g => ({ title: g.title, group: g.group, text: g.text.join('\n').trim() }));
  for (const t of new Set(Object.values(GUIDE_ALIASES))) if (!guideOut.some(g => g.title.startsWith(t))) throw new Error('alias target missing: ' + t);

  // Dealer IQ 02 → seller profiles (table rows). The phone column is NOT carried: the live Hub buyer line comes from the
  // listing record at answer time (the file's own "LIVE DATA FIRST" rule).
  const dl = need('DEALER-IQ-02');
  const rows = dl.split('\n').filter(l => /^\| /.test(l) && !/^\| Seller \|/.test(l) && !/^\|---/.test(l));
  const PREFIX = { 'A F Sales & Service': 'AFS', 'Allied Truck & Trailer Sales': 'ATT', 'Auto Connection 210 LLC': 'ATC', 'Davenport Motors': 'DAV',
    'DeBary Truck Sales': 'DBT', 'Dick Smith Equipment': 'DSE', 'Fannon Land & Auction Co.': 'FAN', "Fat Daddy's Truck Sales": 'FDT',
    "HGR's Truck and Trailer Sales": 'HGR', 'Impex Heavy Metal': 'MPX', "Joe's Tractor Sales": 'JOE', 'Mid-Atlantic Power & Equipment': 'MAP',
    'Suttontown Repair Service': 'SRS', 'The Trailer Source, Inc.': 'TTS', 'Wilson Trailer Sales & Service': 'WTS' };
  const sellers = rows.map(r => {
    const c = r.split('|').slice(1, -1).map(s => s.trim());
    if (!(c[0] in PREFIX)) throw new Error('seller without stock prefix: ' + c[0]);
    return { name: c[0], prefix: PREFIX[c[0]], about: c[1], location: c[2], hours: c[3] };
  });
  const dealerRules = dl.split('\n').filter(l => /^- (LIVE DATA FIRST|UNKNOWN STAYS UNKNOWN|Descriptions are)/.test(l)).join('\n');

  // Finance IQ: accepted content only. The HOLD paragraph (lender-specific claims and route names) is NOT carried.
  const fin = need('FINANCE-IQ-01');
  const finAccepted = fin.split('\n');
  const a = finAccepted.findIndex(l => /^Accepted content:/.test(l));
  const h = finAccepted.findIndex(l => /^HOLD/.test(l));
  if (a < 0 || h < 0 || h < a) throw new Error('finance sections not found');
  const finance = finAccepted.slice(a, h).join('\n').trim();

  // Business IQ: the customer-safe statements and the never-state list (source notes removed).
  const biz = body(need('BUSINESS-IQ-01')).replace(/^#.*\n+/, '');
  const business = biz.replace(/ — verbatim from Torque Talk Product Specification[^:]*:/, ':').replace(/ \(Singular pathway;[^)]*\)/, ' (One financing pathway.)')
    .replace(/\s*\(see also Section 6\.2, items 2 and 4\)/, '').replace(/, validated and approved under §8\.6/, ', validated and approved')
    .replace(/ \(warranties \(partner-pending, unconfirmed\)/, ' (warranties').replace(/\*\*/g, '');
  const buyer = body(need('BUYER-IQ-01')).replace(/^#.*\n+/, '');
  const editorial = body(need('EDITORIAL-IQ-01')).replace(/^#.*\n+/, '');

  return { generated_from: sources, guide_intro: intro, spine: spine.join('\n').trim(), guides: guideOut, guide_aliases: GUIDE_ALIASES,
    sellers, dealer_rules: dealerRules, finance, business, buyer_standard: buyer, editorial };
}

if (require.main === module) {
  fs.writeFileSync(OUT, JSON.stringify(build(), null, 1) + '\n');
  console.log('wrote', OUT);
}
module.exports = { build, OUT };
