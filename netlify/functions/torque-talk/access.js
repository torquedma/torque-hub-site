'use strict';
// Sealed-preview access (Chief 2 -549 P1). In preview mode — the DEFAULT — every request must carry a valid preview pass,
// checked server-side BEFORE any data, ledger or provider call. A pass is HMAC-SHA256-signed by TORQUE_TALK_PREVIEW_SECRET,
// names a participant label and expires (max 7 days). Origin is not authentication; it remains only a browser-side extra.
// Passes are minted offline by the Owner (tools/mint-preview-pass.js); revoking all passes = rotating the secret.
const crypto = require('crypto');

const PASS_HEADER = 'x-torque-talk-pass';
const MAX_PASS_MS = 7 * 24 * 3600 * 1000;
const LABEL_RE = /^[a-z0-9-]{1,24}$/;

function sign(secret, body) { return crypto.createHmac('sha256', secret).update('pass|' + body).digest('base64url'); }

function mintPass(secret, label, ttlMs, now = Date.now()) {
  if (!LABEL_RE.test(label)) throw new Error('label must match ' + LABEL_RE);
  if (!(ttlMs > 0 && ttlMs <= MAX_PASS_MS)) throw new Error('ttl must be > 0 and <= 7 days');
  const body = Buffer.from(JSON.stringify({ p: label, e: now + ttlMs })).toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

// Returns { ok: true, label } or { ok: false }.
function checkPass(secret, pass, now = Date.now()) {
  if (typeof pass !== 'string' || pass.length > 300 || !secret) return { ok: false };
  const [body, sig] = pass.split('.');
  if (!body || !sig) return { ok: false };
  const expect = Buffer.from(sign(secret, body)); const got = Buffer.from(sig);
  if (expect.length !== got.length || !crypto.timingSafeEqual(expect, got)) return { ok: false };
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!LABEL_RE.test(o.p) || typeof o.e !== 'number' || o.e < now || o.e > now + MAX_PASS_MS) return { ok: false };
    return { ok: true, label: o.p };
  } catch (e) { return { ok: false }; }
}

// cfg.accessMode: 'preview' (default) | 'public' (only when explicitly configured, at public launch).
function authorize(cfg, headers, now) {
  if (cfg.accessMode === 'public') return { ok: true, label: 'public' };
  return checkPass(cfg.previewSecret, headers[PASS_HEADER], now);
}

module.exports = { mintPass, checkPass, authorize, PASS_HEADER, MAX_PASS_MS };
