'use strict';
// Torque Talk B4.1, offline tests (synthetic data, mocked PostgREST, ledger and provider; no network, no keys).
// Covers the Chief-ruled whole-turn execution budget: a 50 s application deadline from handler entry (Netlify's documented
// synchronous limit is 60 s), provider calls and inventory requests capped at the time left, no provider call started without
// enough time, a clean fallback on exhaustion (no partial answer, no retry), bounded ledger calls, settlement failure keeping
// the full reservation; and the Walkaround text cap 1,500 → 2,000.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeHandler, TURN_DEADLINE_MS, MIN_PROVIDER_MS } = require('../torque-talk/index.js');
const ledgerMod = require('../torque-talk/ledger.js');
const { loadConfig, perCallWorstUsd, turnReserveUsd } = require('../torque-talk/config.js');
const publicData = require('../torque-talk/public-data.js');
const access = require('../torque-talk/access.js');
const { REPLIES } = require('../torque-talk/guards.js');
const { row } = require('./fixtures/torque-talk-inventory.js');

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const ANON_JWT = `${b64({ alg: 'HS256' })}.${b64({ role: 'anon', iss: 'supabase' })}.synthetic-signature`;
const ORIGIN = 'https://hub.torquedma.com';
const PASS = access.mintPass('p'.repeat(40), 'tester-1', 3600 * 1000);
const ENV = {
  // B7: the B4–B6.1 money and input-bound mechanisms are tested at their original allowances via the supported env
  // override; the new B7 defaults (32,000 input, 4 tool calls, $0.031 per turn) are pinned in torque-talk-b7.test.js.
  TORQUE_TALK_MAX_INPUT_TOKENS: '24000', TORQUE_TALK_MAX_TOOL_CALLS: '3',
  TORQUE_TALK_ENABLED: 'true', TORQUE_TALK_MODEL: 'test-model-id', TORQUE_TALK_OPENAI_KEY: 'test-provider-key-not-real',
  TORQUE_TALK_PRICE_IN_PER_M: '0.10', TORQUE_TALK_PRICE_OUT_PER_M: '0.50',
  TORQUE_TALK_TURN_SECRET: 't'.repeat(40), TORQUE_TALK_IDENT_SECRET: 'i'.repeat(40), TORQUE_TALK_PREVIEW_SECRET: 'p'.repeat(40),
  TORQUE_TALK_LEDGER_DATABASE_URL: 'postgresql://torque_talk_ledger.synthref:not-a-real-password@pooler.invalid:6543/postgres',
  TORQUE_TALK_LEDGER_CA_CERT: fs.readFileSync(path.join(__dirname, 'fixtures/test-ca.pem'), 'utf8'),
  SUPABASE_URL: 'https://synthetic.supabase.invalid', SUPABASE_ANON_KEY: ANON_JWT,
};
const CFG = loadConfig(ENV).cfg;

function resp(status, body) { return { ok: status >= 200 && status < 300, status, json: async () => body }; }
function msg(text) { return { id: 'resp_fx', output: [{ type: 'message', content: [{ type: 'output_text', text }] }], status: 'completed', usage: { input_tokens: 900, output_tokens: 60 } }; }
function toolCall(name, args, id = 'call_1') { return { id: 'resp_fx', output: [{ type: 'function_call', name, arguments: JSON.stringify(args), call_id: id }], status: 'completed', usage: { input_tokens: 800, output_tokens: 20 } }; }
const NULLS = { keyword: null, make: null, category: null, year_min: null, year_max: null, price_min: null, price_max: null, mileage_max: null };

// PostgREST mock honouring select / eq / order=stock.asc / limit / offset over a given row set (public contract enforced).
function restFetch(rows, opts = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(url); const p = u.searchParams; calls.push(u.search);
    if (init.headers && init.headers.apikey !== ENV.SUPABASE_ANON_KEY) return resp(401, {});
    const cols = p.get('select').split(',');
    if (!cols.every(c => publicData.PUBLIC_CONTRACT.includes(c))) return resp(401, { message: 'permission denied for column' });
    let out = rows.slice();
    for (const [k, v] of p.entries()) {
      if (['select', 'limit', 'offset', 'order'].includes(k)) continue;
      const val = decodeURIComponent(v.slice(v.indexOf('.') + 1));
      out = out.filter(r => String(r[k]) === val);
    }
    if (p.get('order') === 'stock.asc,id.asc') out.sort((a, b) => String(a.stock).localeCompare(String(b.stock)) || String(a.id).localeCompare(String(b.id)));
    else if (p.get('order')) return resp(400, { message: 'unexpected order' });
    const off = Number(p.get('offset') || 0), lim = Number(p.get('limit') || 1000);
    if (opts.alwaysFull) return resp(200, Array.from({ length: lim }, () => Object.fromEntries(cols.map(c => [c, rows[0][c]]))));
    return resp(200, out.slice(off, off + lim).map(r => Object.fromEntries(cols.map(c => [c, r[c]]))));
  };
  fn.calls = calls;
  return fn;
}


// World with a controllable clock, hanging requests (resolved only by their abort signal) and a scriptable ledger.
//   opts.clock: { t } fake clock (ms) used as deps.now; opts.restDelay / opts.providerDelay(i): fake ms added per request;
//   opts.restHang / opts.providerHang(i): never answer until aborted; opts.settleFail: settle query throws.
function world(rows, provider, opts = {}) {
  const rest = restFetch(rows);
  const bodies = []; const script = provider.slice(); const rpc = []; const logs = []; const aborts = [];
  const clock = opts.clock || null;
  const hang = (init, tag) => new Promise((_, rej) => init.signal.addEventListener('abort', () => {
    aborts.push(tag); const e = new Error('aborted'); e.name = 'AbortError'; rej(e);
  }));
  const ledgerPool = { async query(sql, params) {
    const f = /reserve\(/.test(sql) ? 'reserve' : 'settle'; rpc.push({ f, params });
    if (f === 'settle' && opts.settleFail) throw new Error('Query read timeout');
    return { rows: [{ r: f === 'reserve' ? { ok: true, reservation: '11111111-1111-4111-8111-111111111111' } : { ok: true } }] };
  } };
  async function fetch(url, init) {
    assert.ok(init.signal, 'every outbound request carries an abort signal');
    if (url === 'https://api.openai.com/v1/responses') {
      const i = bodies.length; bodies.push(JSON.parse(init.body));
      if (opts.providerHang && opts.providerHang(i)) return hang(init, 'provider');
      if (clock && opts.providerDelay) clock.t += opts.providerDelay(i);
      const n = script.shift(); return resp(200, n || msg('ok'));
    }
    if (opts.restHang && opts.restHang(url)) return hang(init, 'rest');
    if (clock && opts.restDelay) clock.t += opts.restDelay;
    return rest(url, init);
  }
  const deps = { env: Object.assign({}, ENV, opts.env || {}), fetch, log: l => logs.push(JSON.parse(l)), ledgerPool };
  if (clock) deps.now = () => clock.t;
  if (opts.turnDeadlineMs) deps.turnDeadlineMs = opts.turnDeadlineMs;
  if (opts.minProviderMs) deps.minProviderMs = opts.minProviderMs;
  return { handler: makeHandler(deps), bodies, rest, rpc, logs, aborts };
}
function ev(body) {
  return { httpMethod: 'POST', headers: { origin: ORIGIN, 'x-nf-client-connection-ip': '203.0.113.9', 'x-torque-talk-pass': PASS }, body: JSON.stringify(body) };
}
const J = r => JSON.parse(r.body || '{}');
const ROWS = [row({ stock: 'P-1', price: '$26,950' }), row({ id: 'x2', stock: 'O-1', price: '$10,500', subcategory: 'Dump Truck' })];
const last = w => w.logs[w.logs.length - 1];
const settleOf = w => w.rpc.filter(x => x.f === 'settle');
const SEARCH = (id = 'c1') => toolCall('search_inventory', Object.assign({}, NULLS, { keyword: 'dump' }), id);

test('B41-T1 budget arithmetic (B7.3: 20 s application deadline + bounded settlement fits the observed 30 s synchronous limit)', () => {
  assert.equal(TURN_DEADLINE_MS, 20000); assert.equal(MIN_PROVIDER_MS, 5000);
  assert.equal(publicData.PUBLIC_DATA_TIMEOUT_MS, 8000);
  const pc = ledgerMod.buildPoolConfig(CFG);
  assert.equal(pc.connectionTimeoutMillis, 3000); assert.equal(pc.query_timeout, 4000);
  assert.equal(pc.connectionString, undefined); assert.equal(pc.ssl.rejectUnauthorized, true);
  assert.ok(TURN_DEADLINE_MS + ledgerMod.LEDGER_CONNECT_TIMEOUT_MS + ledgerMod.LEDGER_QUERY_TIMEOUT_MS <= 27000, 'settlement ends ≥ 3 s before the 30 s limit');
  // Frozen B4 settings unchanged
  assert.equal(CFG.providerTimeoutMs, 30000); assert.equal(CFG.maxToolCalls, 3); assert.equal(CFG.maxOutputTokens, 6000);
  assert.equal(CFG.maxInputTokens, 24000); assert.equal(CFG.reasoningEffort, 'medium'); assert.equal(turnReserveUsd(CFG), 0.0216);
});

test('B41-D1 normal completion inside the budget: answer delivered, valid usage settled, no deadline reason', async () => {
  const clock = { t: Date.now() };
  const w = world(ROWS, [SEARCH(), msg('Two dump trucks fit.')], { clock, providerDelay: () => 4000, restDelay: 300 });
  const r = await w.handler(ev({ stock: 'P-1', message: 'Any dump trucks?' }));
  assert.equal(r.statusCode, 200); assert.equal(J(r).reply, 'Two dump trucks fit.');
  assert.equal(w.bodies.length, 2);
  const s = settleOf(w); assert.equal(s.length, 1); assert.equal(s[0].params[1], true);
  assert.equal(last(w).outcome, 'ok'); assert.equal(last(w).settled, true); assert.equal(last(w).reason, undefined);
  assert.ok(last(w).ms < TURN_DEADLINE_MS);
});

test('B41-D2 deadline reached before the first provider call (slow listing): no reservation, no provider call, clean reply', async () => {
  const clock = { t: Date.now() };
  const w = world(ROWS, [msg('never')], { clock, restDelay: 43000 });
  const r = await w.handler(ev({ stock: 'P-1', message: 'What engine?' }));
  assert.equal(r.statusCode, 503); assert.equal(J(r).reply, REPLIES.unavailable);
  assert.equal(w.bodies.length, 0); assert.equal(w.rpc.length, 0, 'nothing reserved, nothing to settle');
  assert.equal(last(w).reason, 'deadline_before_reserve');
});

test('B41-D3 deadline between provider calls: no further call, clean fallback (no partial answer), known usage settled', async () => {
  const clock = { t: Date.now() };
  const w = world(ROWS, [SEARCH(), msg('never shown')], { clock, providerDelay: i => (i === 0 ? 16000 : 0) });   // B7.3: 4 s left < 5 s minimum
  const r = await w.handler(ev({ stock: 'P-1', message: 'Any dump trucks?' }));
  assert.equal(r.statusCode, 200); assert.equal(J(r).reply, REPLIES.slow, 'B7.3: a controlled reply, never a dead one');
  assert.equal(w.bodies.length, 1, 'second provider call never started');
  assert.equal(last(w).reason, 'deadline'); assert.equal(last(w).outcome, 'fallback');
  const s = settleOf(w); assert.equal(s.length, 1); assert.equal(s[0].params[1], true, 'call 1 usage is known and settled');
  assert.equal(s[0].params[2], 800); assert.equal(s[0].params[3], 20);
});

test('B41-D4 deadline during a provider call: aborted at the turn budget, not the 30 s per-call limit; full reservation kept', async () => {
  const w = world(ROWS, [], { turnDeadlineMs: 600, minProviderMs: 50, providerHang: () => true });
  const t = Date.now();
  const r = await w.handler(ev({ stock: 'P-1', message: 'What engine?' }));
  const took = Date.now() - t;
  assert.ok(took < 3000, `aborted by the budget (${took} ms), not after 30 s`);
  assert.equal(r.statusCode, 200); assert.equal(J(r).reply, REPLIES.slow);
  assert.deepEqual(w.aborts, ['provider']); assert.equal(last(w).reason, 'provider_timeout');
  const s = settleOf(w); assert.equal(s.length, 1);
  assert.equal(s[0].params[1], false, 'usage unknown → the database keeps the full reservation'); assert.equal(s[0].params[4], null);
});

test('B41-D5 slow inventory requests are bounded: page listing and tool search abort at the budget', async () => {
  // a) the page listing hangs → aborted, unavailable reply, nothing reserved
  let w = world(ROWS, [], { turnDeadlineMs: 500, minProviderMs: 50, restHang: () => true });
  let t = Date.now();
  let r = await w.handler(ev({ stock: 'P-1', message: 'What engine?' }));
  assert.ok(Date.now() - t < 3000); assert.equal(r.statusCode, 503); assert.equal(J(r).reply, REPLIES.unavailable);
  assert.deepEqual(w.aborts, ['rest']); assert.equal(last(w).reason, 'public_data_timeout'); assert.equal(w.rpc.length, 0);
  // b) the search tool's inventory read hangs after a successful provider call → aborted, clean fallback, call 1 settled
  w = world(ROWS, [SEARCH()], { turnDeadlineMs: 700, minProviderMs: 50, restHang: url => /order=stock/.test(url) });
  t = Date.now();
  r = await w.handler(ev({ stock: 'P-1', message: 'Any dump trucks?' }));
  assert.ok(Date.now() - t < 3000); assert.equal(r.statusCode, 200); assert.equal(J(r).reply, REPLIES.fallback);
  assert.deepEqual(w.aborts, ['rest']); assert.equal(last(w).reason, 'public_data_timeout'); assert.equal(w.bodies.length, 1);
  const s = settleOf(w); assert.equal(s.length, 1); assert.equal(s[0].params[1], true);
});

test('B41-D6 inventory requests never exceed 8 s and never start past the deadline', async () => {
  // budget left < 250 ms → the request is not started
  await assert.rejects(publicData.getListing(CFG, restFetch(ROWS), 'P-1', () => 100), /public_data_deadline/);
  // no budget given (direct use) → still bounded by the 8 s request timeout: verify the timer value via a fake setTimeout
  const seen = []; const orig = global.setTimeout;
  global.setTimeout = (fn, ms) => { seen.push(ms); return orig(fn, 0x7fffffff > ms ? ms : 1); };
  try {
    await publicData.getListing(CFG, restFetch(ROWS), 'P-1');
    await publicData.getListing(CFG, restFetch(ROWS), 'P-1', () => 3000);
  } finally { global.setTimeout = orig; }
  assert.deepEqual(seen, [8000, 3000]);
});

test('B41-D7 settlement failure: the answer is still delivered, nothing is released, the turn is marked unsettled', async () => {
  const w = world(ROWS, [msg('The engine is listed as a 5.2L.')], { settleFail: true });
  const r = await w.handler(ev({ stock: 'P-1', message: 'What engine?' }));
  assert.equal(r.statusCode, 200); assert.equal(J(r).reply, 'The engine is listed as a 5.2L.');
  assert.deepEqual(w.rpc.map(x => x.f), ['reserve', 'settle'], 'exactly one settle attempt, no retry, no release call');
  assert.equal(last(w).settled, false);
});

test('B41-D8 provider calls are capped at the time left (never the full 30 s late in a turn)', async () => {
  const clock = { t: Date.now() };
  const seen = []; const orig = global.setTimeout;
  const w = world(ROWS, [SEARCH(), msg('ok')], { clock, providerDelay: i => (i === 0 ? 8000 : 0) });
  global.setTimeout = (fn, ms) => { seen.push(ms); return orig(fn, 0x7fffffff > ms ? ms : 1); };
  let r;
  try { r = await w.handler(ev({ stock: 'P-1', message: 'Any dump trucks?' })); } finally { global.setTimeout = orig; }
  assert.equal(J(r).reply, 'ok');
  // B7.3: listing read → 8 s; call 1 at t≈0 → 20 s (the turn budget, not the 30 s per-call limit); search read → 8 s;
  // call 2 at t≈8 s → 12 s left
  assert.deepEqual(seen.filter(ms => ms >= 1000), [8000, 20000, 8000, 12000]);
});

test('B41-W1 Walkaround text cap 2,000: the 1,547-character live passage is sent whole; longer is capped', () => {
  const live = 'y'.repeat(1547);
  assert.equal(publicData.walkaroundOf({ torque_take: [live] }).torque_take[0], live);
  assert.equal(publicData.walkaroundOf({ decision_factors: { makes_it_a_yes: ['z'.repeat(2500)] } }).buyer_checklist[0].length, 2000);
  assert.equal(publicData.WALK_TEXT_MAX, 2000);
});

// ---------- B7.3 (Chief 1): D3 response reliability and G1 mixed finance questions ----------
test('B73-D3 with little time left the next call has tools off (the model answers from what it has); within the 30 s limit', async () => {
  const { TOOLS_OFF_MS } = require('../torque-talk/index.js');
  assert.equal(TOOLS_OFF_MS, 14000);   // B7.4: 9 s → 12 s; FQA R8: 12 s → 14 s
  const clock = { t: Date.now() };
  const w = world(ROWS, [SEARCH(), msg('Two dump trucks fit.')], { clock, providerDelay: i => (i === 0 ? 12000 : 0) });
  const r = await w.handler(ev({ stock: 'P-1', message: 'Any dump trucks?' }));
  assert.equal(J(r).reply, 'Two dump trucks fit.');
  assert.ok(w.bodies[0].tools.length > 0, 'first call may use tools');
  assert.deepEqual(w.bodies[1].tools, [], '8 s left < 14 s: tools off, answer now');
  // B7.4: that answer-now call is told to answer from what it has and runs at the faster effort.
  assert.equal(w.bodies[1].reasoning.effort, 'low');
  assert.ok(w.bodies[1].input.some(i => i.role === 'developer' && /Answer the buyer now from what you have already looked up/.test(i.content)));
  assert.equal(w.bodies[0].reasoning.effort, 'medium', 'the first call keeps the configured effort');
  assert.equal(last(w).fast_answer, true);
  assert.equal(last(w).outcome, 'ok');
});

test('B73-G1 a message mixing financing with an inventory question reaches the model with a decline-the-finance note', async () => {
  const w = world(ROWS, [msg('I can\'t give payment figures; use Get Pre-Approved. Yes, there is a dump truck.')]);
  const r = await w.handler(ev({ stock: 'P-1', message: 'you got a dump truck? and what would my payment be with 10% down' }));
  assert.equal(w.bodies.length, 1, 'answered by the model, not the fixed reply');
  const notes = w.bodies[0].input.filter(i => i.role === 'developer');
  assert.equal(notes.length, 1); assert.match(notes[0].content, /can't give rates, payments or approval answers.*Get Pre-Approved.*answer the rest/);
  assert.match(J(r).reply, /Get Pre-Approved/);
  // A message that is only about financing still gets the fixed reply, with no model call.
  const w2 = world(ROWS, [msg('never')]);
  const r2 = await w2.handler(ev({ stock: 'P-1', message: 'what would my monthly payment be on this?' }));
  assert.equal(J(r2).reply, REPLIES.finance); assert.equal(w2.bodies.length, 0);
});
