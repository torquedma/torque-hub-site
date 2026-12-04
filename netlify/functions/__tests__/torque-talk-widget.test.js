'use strict';
// Torque Talk widget 1.2: dynamic placeholder from existing inventory classification (no stock numbers), and source-level
// UI guarantees (inline bar in #tt-slot, no floating launcher, no orange launcher button, textContent-only, no forms).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const WIDGET = path.join(__dirname, '../../../js/torque-talk-widget.js');
const { nounFor, placeholderFor, netlifyPreviewHost } = require(WIDGET);

test('W1 Owner examples: truck / trailer / tractor / excavator / forklift', () => {
  assert.equal(placeholderFor(null, 'Trucks', 'Cab & Chassis'), 'Ask me anything about this truck...');
  assert.equal(placeholderFor(null, 'Trailers', 'Dump Trailer'), 'Ask me anything about this trailer...');
  assert.equal(placeholderFor(null, 'Farm', 'Tractor'), 'Ask me anything about this tractor...');
  assert.equal(placeholderFor(null, 'Construction', 'Excavator'), 'Ask me anything about this excavator...');
  assert.equal(placeholderFor(null, 'Construction', 'Forklift'), 'Ask me anything about this forklift...');
});

test('W2 unrecognized classification → listing; marketplace scope → Torque Hub', () => {
  for (const [c, s] of [[null, null], ['', ''], ['Construction', 'Other'], ['Construction', 'Skid Steer Attachment'], ['Farm', 'Turf & Grounds Care'],
    ['Other', 'Other'], ['Landscape', 'Reel / Cable'], ['Construction', '<img src=x>'], ['Farm', 'X'.repeat(60)]]) {
    assert.equal(placeholderFor(null, c, s), 'Ask me anything about this listing...', `${c}/${s}`);
  }
  assert.equal(placeholderFor('site', 'Trucks', 'Dump Truck'), 'Ask me anything about Torque Hub...');
});

test('W3 every live classification shape maps to a sensible noun (production category/subcategory census 2026-12-02)', () => {
  const cases = {
    'Trucks|Box Truck': 'truck', 'Trucks|Cargo Van': 'van', 'Trucks|Passenger Van': 'van', 'Trucks|Step Van': 'van', 'Trucks|Yard Spotter': 'truck',
    'Trailers|Reefer Trailer': 'trailer', 'Trailers|Reel / Cable Trailer': 'trailer',
    'Construction|Mini Excavator': 'mini excavator', 'Construction|Skid Steer': 'skid steer', 'Construction|Wheel Loader': 'wheel loader',
    'Construction|Compact Track Loader': 'compact track loader', 'Construction|Air Compressor': 'air compressor',
    'Farm|Baler': 'baler', 'Farm|Hay Rake': 'hay rake', 'Farm|Disc Harrow': 'disc harrow', 'Farm|V-Ripper': 'v-ripper',
    'Landscape|Zero Turn Mower': 'zero turn mower', 'Landscape|Stand-On Blower': 'stand-on blower',
    'Other|Boat': 'boat', 'Other|Golf Cart': 'golf cart', 'Other|SUV': 'SUV', 'Other|Side by Side': 'side by side',
  };
  for (const [k, v] of Object.entries(cases)) { const [c, s] = k.split('|'); assert.equal(nounFor(c, s), v, k); }
});

test('W4 widget source: inline bar in #tt-slot, no floating launcher or orange button, no forms, textContent only', () => {
  const src = fs.readFileSync(WIDGET, 'utf8');
  assert.match(src, /getElementById\('tt-slot'\)/); assert.match(src, /id: 'tt-bar'/); assert.match(src, /'Torque Talk'/);
  assert.doesNotMatch(src, /tt-root|position:fixed;right:16px;bottom:16px|'tt-open'/);
  assert.doesNotMatch(src, /<form|createElement\('form'|innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(src, /stock\s*===\s*['"][A-Z]{2,4}-/, 'no hard-coded stock numbers');
  const html = fs.readFileSync(path.join(__dirname, '../../../vehicle.html'), 'utf8');
  assert.match(html, /<div class="tt-slot" id="tt-slot"><\/div>/);
  assert.match(html, /<script src="\/js\/torque-talk-widget\.js" defer><\/script>/);
});

test('W5 B6.1-L login: only non-production Netlify hosts skip the pass gate; production keeps credentials omitted', () => {
  for (const h of ['site-tech-torque-talk-a1-local--torque-hub-site.netlify.app', '6b11bec72fd9daf45ca2a79c--torque-hub-site.netlify.app',
    'deploy-preview-12--torque-hub-site.netlify.app']) assert.equal(netlifyPreviewHost(h), true, h);
  for (const h of ['hub.torquedma.com', 'torque-hub-site.netlify.app', 'main--torque-hub-site.netlify.app', 'evil--torque-hub-site.netlify.app.evil.com',
    'x--other-site.netlify.app', 'localhost', '']) assert.equal(netlifyPreviewHost(h), false, h);
  const src = fs.readFileSync(WIDGET, 'utf8');
  assert.match(src, /var CREDENTIALS = PREVIEW_HOST \? 'same-origin' : 'omit';/);
  assert.equal((src.match(/credentials: CREDENTIALS/g) || []).length, 2, 'both fetches use the host-scoped credentials');
  assert.doesNotMatch(src, /credentials: 'include'/);
  assert.match(src, /if \(!pass && slot\.getAttribute\('data-tt-public'\) !== '1' && !PREVIEW_HOST\) return;/);
});
