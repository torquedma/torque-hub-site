'use strict';
// Torque Talk configuration. Every value comes from the Netlify environment; nothing is hard-coded that the
// Owner has not confirmed. Missing or invalid configuration FAILS CLOSED (the function answers 503, no provider call).

function num(env, name, dflt, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return dflt;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) return NaN;
  return v;
}

// The widget path may only ever hold the PUBLIC (anon / publishable) key. A secret or service-role key is refused.
function isPublicKey(key) {
  if (typeof key !== 'string' || key.length < 20) return false;
  if (key.startsWith('sb_secret_')) return false;
  if (key.startsWith('sb_publishable_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return payload && payload.role === 'anon';
  } catch (e) {
    return false;
  }
}

// The ledger connection must be the dedicated least-privilege role (pooler form "torque_talk_ledger.<project-ref>" allowed),
// never postgres/service/admin users. v3 (Chief 2 -550 M3): the URL may carry NO query parameters at all — TLS settings come
// only from the explicit configuration (project CA + full verification), so sslmode=no-verify/require/disable, sslrootcert,
// ssl=false or any other URL option can never replace or weaken certificate verification.
function isLedgerUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return false;
    const user = decodeURIComponent(u.username);
    if (user !== 'torque_talk_ledger' && !/^torque_talk_ledger\.[a-z0-9]+$/.test(user)) return false;
    if (!u.password || !u.hostname || u.search !== '' || u.hash !== '') return false;
    // A DNS hostname is required: certificate identity is checked against it (an IP literal cannot be verified as SNI).
    if (require('net').isIP(u.hostname.replace(/^\[|\]$/g, '')) || !/^[a-z0-9.-]+$/i.test(u.hostname)) return false;
    if (!/^\/[A-Za-z0-9_]+$/.test(u.pathname)) return false;
    return true;
  } catch (e) { return false; }
}

// Owner-placed project root CA (PEM). Literal "\n" sequences are accepted for single-line env editors. Must parse as X.509.
function parseCa(pem) {
  if (typeof pem !== 'string') return null;
  const text = pem.replace(/\\n/g, '\n').trim();
  if (!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(text)) return null;
  try { const x = new (require('crypto').X509Certificate)(text); return x.ca ? text : null; } catch (e) { return null; }
}

function loadConfig(env = process.env) {
  if (env.TORQUE_TALK_ENABLED !== 'true') return { ok: false, reason: 'disabled' };
  const cfg = {
    model: (env.TORQUE_TALK_MODEL || '').trim(),
    openaiKey: env.TORQUE_TALK_OPENAI_KEY || '',
    priceInPerM: num(env, 'TORQUE_TALK_PRICE_IN_PER_M', NaN, 0.000001, 100),
    priceOutPerM: num(env, 'TORQUE_TALK_PRICE_OUT_PER_M', NaN, 0.000001, 400),
    maxOutputTokens: num(env, 'TORQUE_TALK_MAX_OUTPUT_TOKENS', 6000, 50, 16000),   // B4: 1,500 → 6,000 (includes reasoning tokens, per OpenAI's reasoning guide)
    maxInputTokens: num(env, 'TORQUE_TALK_MAX_INPUT_TOKENS', 32000, 1000, 64000),   // B4: 10,000 → 24,000; B7: 32,000 (Knowledge Library instructions + seller and guide lookups)
    maxInputChars: num(env, 'TORQUE_TALK_MAX_INPUT_CHARS', 1500, 50, 4000),
    historyTurns: num(env, 'TORQUE_TALK_HISTORY_TURNS', 8, 0, 20),   // B4: question/answer pairs the model sees, in full (was 4, cut)
    maxToolCalls: num(env, 'TORQUE_TALK_MAX_TOOL_CALLS', 4, 0, 5),   // B7: 3 → 4 (seller and buying-guide lookups alongside search)
    providerTimeoutMs: num(env, 'TORQUE_TALK_PROVIDER_TIMEOUT_MS', 30000, 1000, 60000),   // B4: 15 s → 30 s for medium reasoning on larger inputs
    // B4: explicit reasoning effort. OpenAI's gpt-6-luna page: effort supports none, low, medium (default), high, xhigh, max.
    reasoningEffort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'].includes((env.TORQUE_TALK_REASONING_EFFORT || 'medium').trim())
      ? (env.TORQUE_TALK_REASONING_EFFORT || 'medium').trim() : null,
    turnSecret: env.TORQUE_TALK_TURN_SECRET || '',
    identSecret: env.TORQUE_TALK_IDENT_SECRET || '',
    ledgerDbUrl: env.TORQUE_TALK_LEDGER_DATABASE_URL || '',
    ledgerCa: parseCa(env.TORQUE_TALK_LEDGER_CA_CERT),
    accessMode: env.TORQUE_TALK_ACCESS === 'public' ? 'public' : 'preview',   // anything but an explicit 'public' = sealed preview
    previewSecret: env.TORQUE_TALK_PREVIEW_SECRET || '',
    supabaseUrl: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
    supabasePublicKey: env.SUPABASE_ANON_KEY || '',
    allowedOrigins: (env.TORQUE_TALK_ALLOWED_ORIGINS || 'https://hub.torquedma.com').split(',').map(s => s.trim()).filter(Boolean),
  };
  if (!cfg.model) return { ok: false, reason: 'model_unset' };
  if (!cfg.openaiKey) return { ok: false, reason: 'provider_key_unset' };
  if (!cfg.reasoningEffort) return { ok: false, reason: 'bad_reasoningEffort' };
  for (const k of ['priceInPerM', 'priceOutPerM', 'maxOutputTokens', 'maxInputTokens', 'maxInputChars', 'historyTurns', 'maxToolCalls', 'providerTimeoutMs']) {
    if (!Number.isFinite(cfg[k])) return { ok: false, reason: 'bad_' + k };
  }
  for (const k of ['turnSecret', 'identSecret']) {
    if (cfg[k].length < 32) return { ok: false, reason: 'weak_' + k };
  }
  if (cfg.accessMode === 'preview' && cfg.previewSecret.length < 32) return { ok: false, reason: 'weak_previewSecret' };
  if (!isLedgerUrl(cfg.ledgerDbUrl)) return { ok: false, reason: 'bad_ledger_url' };
  if (!cfg.ledgerCa) return { ok: false, reason: 'bad_ledger_ca' };
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(cfg.supabaseUrl)) return { ok: false, reason: 'bad_supabase_url' };
  if (!isPublicKey(cfg.supabasePublicKey)) return { ok: false, reason: 'non_public_key' };
  if (!cfg.allowedOrigins.every(o => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o))) return { ok: false, reason: 'bad_origins' };
  return { ok: true, cfg };
}

// Worst-case dollar cost of one provider call, and of one whole turn (first call + one per tool round).
function perCallWorstUsd(cfg) {
  return (cfg.maxInputTokens * cfg.priceInPerM + cfg.maxOutputTokens * cfg.priceOutPerM) / 1e6;
}
function turnReserveUsd(cfg) {
  return Math.ceil(perCallWorstUsd(cfg) * (cfg.maxToolCalls + 1) * 1e6) / 1e6;
}
function costUsd(cfg, inTok, outTok) {
  return (inTok * cfg.priceInPerM + outTok * cfg.priceOutPerM) / 1e6;
}

module.exports = { loadConfig, isPublicKey, isLedgerUrl, parseCa, perCallWorstUsd, turnReserveUsd, costUsd };
