'use strict';
// Turn integrity. The server signs every accepted turn (visitor and assistant) with HMAC-SHA256, bound to a
// conversation id, the page stock and the turn index. Unsigned or forged turns are dropped before the model sees them.
const crypto = require('crypto');

const TOKEN_TTL_MS = 30 * 60 * 1000;
// B6: turns verified per request (50 question/answer pairs). The continuation state is read from the last verified turn, so
// this must cover a whole realistic conversation (was 40 entries, after which the chain would resume from a stale answer).
const MAX_HISTORY_ENTRIES = 100;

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

// B6: an assistant turn may carry `ctx`, the native-continuation state (JSON string: OpenAI response id `r`, its usage anchor
// `a`, the page price `p`, buyer-stated figures `b` and the instructions+tools size `o` it was answered with). It is signed with the turn, so it cannot be forged or edited.
const CTX_MAX = 600;
function signTurn(secret, conv, index, role, text, ctx) {
  return hmac(secret, `turn|${conv}|${index}|${role}|${text}` + (typeof ctx === 'string' ? `|ctx|${ctx}` : ''));
}

function parseCtx(ctx) {
  if (typeof ctx !== 'string' || ctx.length > CTX_MAX) return null;
  try {
    const o = JSON.parse(ctx);
    // B7.4: m (1-3) = buyer messages since the last delivered answer that were never answered. A missed first turn has no
    // response id yet (r null): the next turn starts a fresh chain.
    const m = Number.isInteger(o.m) && o.m >= 1 && o.m <= 3 ? o.m : 0;
    const rOk = typeof o.r === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(o.r);
    if (!o || !(rOk || (o.r === null && m > 0)) || !Number.isInteger(o.a) || o.a < 0) return null;
    if (!(typeof o.p === 'number' && Number.isFinite(o.p))) return null;
    const b = Array.isArray(o.b) ? o.b.filter(v => typeof v === 'number' && Number.isFinite(v)).slice(0, 12) : [];
    if (!Number.isInteger(o.o) || o.o < 0) return null;
    return { r: rOk ? o.r : null, a: o.a, p: o.p, b, o: o.o, m };
  } catch (e) { return null; }
}

// Keeps only the contiguous prefix of correctly signed turns, then the last `keep` of them.
function verifyHistory(secret, conv, history, keep) {
  if (!conv || !Array.isArray(history)) return { turns: [], dropped: Array.isArray(history) ? history.length : 0 };
  const turns = [];
  for (let i = 0; i < history.length && i < MAX_HISTORY_ENTRIES; i++) {
    const t = history[i];
    if (!t || (t.role !== 'user' && t.role !== 'assistant') || typeof t.text !== 'string' || t.text.length > 4000) break;
    const ctx = t.role === 'assistant' && typeof t.ctx === 'string' && t.ctx.length <= CTX_MAX ? t.ctx : undefined;
    if (!safeEq(t.sig || '', signTurn(secret, conv, i, t.role, t.text, ctx))) break;
    turns.push({ role: t.role, text: t.text, ctx });
  }
  // The continuation state is taken only from the last verified turn, and only if it is an assistant turn carrying ctx.
  const last = turns[turns.length - 1];
  const ctx = last && last.role === 'assistant' ? parseCtx(last.ctx) : null;
  return { turns: turns.slice(-keep * 2).map(t => ({ role: t.role, text: t.text })), dropped: history.length - turns.length, nextIndex: turns.length, ctx };
}

module.exports = { issueToken, verifyToken, signTurn, verifyHistory, parseCtx, TOKEN_TTL_MS, CTX_MAX, MAX_HISTORY_ENTRIES };
