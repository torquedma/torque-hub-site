'use strict';
// Turn integrity. The server signs every accepted turn (visitor and assistant) with HMAC-SHA256, bound to a
// conversation id, the page stock and the turn index. Unsigned or forged turns are dropped before the model sees them.
const crypto = require('crypto');

const TOKEN_TTL_MS = 30 * 60 * 1000;

function hmac(secret, s) { return crypto.createHmac('sha256', secret).update(s).digest('base64url'); }
function safeEq(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function issueToken(secret, stock, now = Date.now(), conv = crypto.randomBytes(12).toString('base64url')) {
  const body = Buffer.from(JSON.stringify({ c: conv, s: stock, e: now + TOKEN_TTL_MS })).toString('base64url');
  return { token: `${body}.${hmac(secret, 'tok|' + body)}`, conv };
}

// Returns the conversation id if the token is valid for this stock, else null (caller starts a new conversation).
function verifyToken(secret, token, stock, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 400) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig || !safeEq(sig, hmac(secret, 'tok|' + body))) return null;
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (o.s !== stock || typeof o.e !== 'number' || o.e < now || typeof o.c !== 'string') return null;
    return o.c;
  } catch (e) { return null; }
}

function signTurn(secret, conv, index, role, text) { return hmac(secret, `turn|${conv}|${index}|${role}|${text}`); }

// Keeps only the contiguous prefix of correctly signed turns, then the last `keep` of them.
function verifyHistory(secret, conv, history, keep) {
  if (!conv || !Array.isArray(history)) return { turns: [], dropped: Array.isArray(history) ? history.length : 0 };
  const turns = [];
  for (let i = 0; i < history.length && i < 40; i++) {
    const t = history[i];
    if (!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.text !== 'string' || t.text.length > 4000) break;
    if (!safeEq(t.sig || '', signTurn(secret, conv, i, t.role, t.text))) break;
    turns.push({ role: t.role, text: t.text });
  }
  return { turns: turns.slice(-keep * 2), dropped: history.length - turns.length, nextIndex: turns.length };
}

module.exports = { issueToken, verifyToken, signTurn, verifyHistory, TOKEN_TTL_MS };
