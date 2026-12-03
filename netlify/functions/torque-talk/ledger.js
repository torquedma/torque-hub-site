'use strict';
// Cost-stop ledger client (B2, v2). Connects to Postgres as the dedicated role torque_talk_ledger, whose ONLY privilege is
// EXECUTE on torque_talk.reserve / torque_talk.settle (no table access, no anonymous RPC, no service-role key, no shared
// secret parameter). Anything other than an explicit { ok: true } is a refusal: the ledger FAILS CLOSED.
const crypto = require('crypto');

const LEDGER_CONNECT_TIMEOUT_MS = 3000, LEDGER_QUERY_TIMEOUT_MS = 4000;   // B4.1

// v3 (M3): the pool is built from explicit fields — never from a connection string — so no URL parameter can alter TLS.
// TLS: the Owner-placed project CA, rejectUnauthorized true and Node's default hostname check against the pooler host.
function buildPoolConfig(cfg) {
  const u = new URL(cfg.ledgerDbUrl);
  return {
    host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    database: u.pathname.slice(1), max: 1, idleTimeoutMillis: 10000,
    // B4.1: bounded ledger calls. Connect ≤ 3 s and each query ≤ 4 s (client-side; nothing is changed on the server). A timed-out
    // reserve is a refusal (no provider call); a timed-out settle leaves the reservation counting in full.
    connectionTimeoutMillis: LEDGER_CONNECT_TIMEOUT_MS, query_timeout: LEDGER_QUERY_TIMEOUT_MS,
    ssl: { ca: cfg.ledgerCa, rejectUnauthorized: true, servername: u.hostname },
  };
}

let sharedPool = null;
function defaultPool(cfg) {
  if (!sharedPool) {
    const { Pool } = require('pg');
    sharedPool = new Pool(buildPoolConfig(cfg));
    sharedPool.on('error', () => { /* a broken idle client is discarded; the next call fails closed or reconnects */ });
  }
  return sharedPool;
}

// Stable keyed pseudonym of the connection address (Chief 2 -549 P3): no daily rotation, so per-day buckets (New York day,
// computed in SQL) and the rolling window behave across both UTC and New York midnights. The clear address is never stored.
function identityHash(identSecret, ip) {
  return crypto.createHmac('sha256', identSecret).update(`ident|${ip || 'unknown'}`).digest('hex').slice(0, 32);
}

async function call(pool, sql, params) {
  try {
    const r = await pool.query(sql, params);
    const v = r && r.rows && r.rows[0] && r.rows[0].r;
    return v && typeof v === 'object' ? v : { ok: false, reason: 'ledger_unavailable' };
  } catch (e) {
    return { ok: false, reason: 'ledger_unavailable' };
  }
}

async function reserve(cfg, pool, identHash, estimateUsd) {
  const r = await call(pool || defaultPool(cfg), 'select torque_talk.reserve($1, $2) as r', [identHash, estimateUsd]);
  if (r.ok === true && typeof r.reservation === 'string') return { ok: true, reservation: r.reservation };
  return { ok: false, reason: typeof r.reason === 'string' ? r.reason : 'ledger_unavailable' };
}

// usage = { valid, input, output }. Invalid usage → the database keeps the full reservation charged. Actual cost is sent
// unclamped; the database records an overrun instead of hiding it. If settle fails, the reservation keeps counting in full.
async function settle(cfg, pool, reservation, usage, actualUsd, outcome) {
  const valid = !!usage.valid && Number.isFinite(actualUsd);
  const r = await call(pool || defaultPool(cfg), 'select torque_talk.settle($1, $2, $3, $4, $5, $6) as r', [
    reservation, valid, valid ? usage.input : null, valid ? usage.output : null,
    valid ? Math.ceil(actualUsd * 1e6) / 1e6 : null, outcome]);
  return r.ok === true;
}

module.exports = { identityHash, reserve, settle, buildPoolConfig, LEDGER_CONNECT_TIMEOUT_MS, LEDGER_QUERY_TIMEOUT_MS };
