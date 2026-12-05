'use strict';
// Torque Talk B7.4 (Chief 1 final quality amendment, 2026-12-04), offline tests (synthetic data, mocked PostgREST, ledger and
// provider; no network, no keys). 1 response capacity (answer-now call, chain restart, compact compare payloads, parallel tool
// calls, stable instruction prefix); 2 sales intelligence (instruction lines); 3 continuity across a timed-out turn; 4 mixed
// finance (a decline is not a claim; verified bundle totals); 5 comparative ranking (GVWR / horsepower sorts, exact type filter).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeHandler, instructionsFor, MISSED_PREFIX, ANSWER_NOW_NOTE, CHAIN_RESTART_TOKENS, TOOLS_OFF_MS } = require('../torque-talk/index.js');
const { TOOLS } = require('../torque-talk/provider.js');
const ledgerMod = require('../torque-talk/ledger.js');
const { loadConfig, perCallWorstUsd, turnReserveUsd } = require('../torque-talk/config.js');
const publicData = require('../torque-talk/public-data.js');
const access = require('../torque-talk/access.js');
const { REPLIES, outputGuard, buyerFigures, financeClaim, totals } = require('../torque-talk/guards.js');
const turnsMod = require('../torque-talk/turns.js');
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

// World: scripted provider; a script entry { timeout: true } behaves like the turn deadline aborting the call (provider_timeout).
function world(rows, provider, opts = {}) {
  const rest = restFetch(rows);
  const bodies = []; const script = provider.slice(); const rpc = []; const logs = [];
  const clock = opts.clock || null;
  const ledgerPool = { async query(sql, params) {
    const f = /reserve\(/.test(sql) ? 'reserve' : 'settle'; rpc.push({ f, params });
    return { rows: [{ r: f === 'reserve' ? { ok: true, reservation: '11111111-1111-4111-8111-111111111111' } : { ok: true } }] };
  } };
  async function fetch(url, init) {
    if (url === 'https://api.openai.com/v1/responses') {
      const i = bodies.length; bodies.push(JSON.parse(init.body));
      if (clock && opts.providerDelay) clock.t += opts.providerDelay(i);
      const n = script.shift();
      if (n && n.timeout) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
      return resp(200, n || msg('ok'));
    }
    return rest(url, init);
  }
  const deps = { env: Object.assign({}, ENV, opts.env || {}), fetch, log: l => logs.push(JSON.parse(l)), ledgerPool };
  if (clock) deps.now = () => clock.t;
  return { handler: makeHandler(deps), bodies, rpc, logs };
}
function ev(body) {
  return { httpMethod: 'POST', headers: { origin: ORIGIN, 'x-nf-client-connection-ip': '203.0.113.9', 'x-torque-talk-pass': PASS }, body: JSON.stringify(body) };
}
const J = r => JSON.parse(r.body || '{}');
const say = (text, id, inTok = 3000, outTok = 300) => ({ id, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  usage: { input_tokens: inTok, output_tokens: outTok, output_tokens_details: { reasoning_tokens: 100 } } });
const search = (args, id, inTok = 2500) => ({ id, status: 'completed', output: [{ type: 'function_call', name: 'search_inventory', arguments: JSON.stringify(Object.assign({ dealer: null, transmission: null, sort: null, page: null }, NULLS, args)), call_id: 'call_' + id }],
  usage: { input_tokens: inTok, output_tokens: 80 } });
const TIMEOUT = { timeout: true };

const kd = lines => 'Key Details\n' + lines.map(l => '- ' + l).join('\n') + '\n\nOverview\nSynthetic.';
const baseRows = () => [
  row({ id: 'p', stock: 'DSE-6580', price: '$29,500', year: '2022', make: 'John Deere', model: '35G', category: 'Construction', subcategory: 'Mini Excavator', trim: '' }),
  row({ id: 'a', stock: 'JOE-12721671', price: '$12,900', year: '', make: 'Massey Ferguson', model: 'GC2310', category: 'Farm', subcategory: 'Tractor', trim: '',
    description: kd(['Loader: Front-End Loader', 'Backhoe: Yes', 'Hours Shown: 848']) }),
  row({ id: 'b', stock: 'SRS-071501', price: '$24,500', year: '2006', make: 'Kubota', model: 'L4630', category: 'Farm', subcategory: 'Tractor', trim: '',
    description: kd(['Loader: Kubota LA853, 2,374 lb Lift Capacity']) }),
  row({ id: 't1', stock: 'HGR-TV111443', price: '$7,295', year: '2027', make: 'Covered Wagon', model: '18ft', category: 'Trailers', subcategory: 'Equipment Trailer', trim: '', description: kd(['GVWR: 14,000 lb']) }),
  row({ id: 't2', stock: 'MPX-BTR1831', price: '5500', year: '2003', make: 'Big Tex', model: '49 ft', category: 'Trailers', subcategory: 'Equipment Trailer', trim: '', description: kd(['GVWR: 18,000 lb', 'Neck: Fixed']) }),
  row({ id: 't3', stock: 'HGR-7R1241139', price: '$6,995', year: '2024', make: 'Texas Bragg', model: '18ft', category: 'Trailers', subcategory: 'Equipment Trailer', trim: '', description: kd(['Axles: 6000 lb']) }),
  row({ id: 't4', stock: 'MPX-DTR8088', price: '3500', year: '2020', make: 'Down 2 Earth', model: '16 ft', category: 'Trailers', subcategory: 'Equipment Trailer', trim: '', description: kd(['GVWR: 7,000 lb']) }),
  row({ id: 't5', stock: 'FDT-040103', price: '$6,500', year: '1999', make: 'Nu Van', model: 'Curtain', category: 'Trailers', subcategory: 'Curtain-Side Trailer', trim: '', description: kd(['GVWR: 80,000 lb']) }),
  row({ id: 't6', stock: 'HGR-TF999001', price: '$4,000', year: '2025', make: 'Covered Wagon', model: '6x12', category: 'Trailers', subcategory: 'Landscape Trailer', trim: '', description: kd(['GVWR: 2,990 lb']) }),
  row({ id: 'h1', stock: 'MAP-816313', price: '32500', year: '2013', make: 'Deere', model: '333E', category: 'Construction', subcategory: 'Compact Track Loader', trim: '', horsepower: '100 HP' }),
  row({ id: 'h2', stock: 'MPX-4BOB1682', price: '41500', year: '2021', make: 'Bobcat', model: 'T770', category: 'Construction', subcategory: 'Compact Track Loader', trim: '', horsepower: '92 HP' }),
  row({ id: 'h3', stock: 'MPX-4BOB0001', price: '30000', year: '2019', make: 'Bobcat', model: 'T650', category: 'Construction', subcategory: 'Compact Track Loader', trim: '', horsepower: null }),
];
function conversation(rows = baseRows(), stock = 'DSE-6580') {
  const c = { token: null, history: [], rows, bodies: [], logs: [] };
  c.turn = async (message, script, opts = {}) => {
    const w = world(c.rows, script, opts);
    const r = J(await w.handler(ev({ stock, message, token: c.token, history: c.history })));
    if (r.token) { if (r.token !== c.token) c.history = []; c.token = r.token; }
    if (Array.isArray(r.turns)) c.history = c.history.concat(r.turns);
    c.bodies.push(...w.bodies); c.logs.push(...w.logs);
    return { r, w, meta: w.logs[w.logs.length - 1] };
  };
  return c;
}
const fetchRows = rows => async (url) => { const p = new URL(url).searchParams; const off = +p.get('offset') || 0; const cols = p.get('select').split(',');
  return resp(200, rows.slice(off, off + (+p.get('limit'))).map(r => Object.fromEntries(cols.map(k => [k, r[k]])))); };
const S = (rows, args) => publicData.searchInventory(CFG, fetchRows(rows), Object.assign({ dealer: null, transmission: null, sort: null, page: null }, NULLS, args));

// ---------- 4. Mixed finance: the decline is not a claim; verified inventory arithmetic ----------
test('B74-F1 a sentence in which Torque Talk declines a payment, rate or approval answer passes; every real claim is still refused', () => {
  const G = new Map([['DSE-6580', 29500], ['JOE-12721671', 12900]]);
  const ok = t => outputGuard(t, G, new Set([30000])).ok;
  for (const t of ['I can\'t tell you what the monthly payment would be; use Get Pre-Approved on the listing.',
    'I can\'t quote payments of any kind.', 'I can\'t say what it would cost per month.', 'I don’t give rates or payments; Get Pre-Approved does.',
    'I\'m not able to tell you whether you\'d be approved for financing.']) assert.equal(ok(t), true, t);
  for (const t of ['I can\'t promise that, but you\'ll be approved easily.', 'I can\'t quote it, but the payment of $400 per month is typical.',
    'Your monthly payment would be around $600.', 'I can\'t tell you the monthly payment would be $500.', 'APR is 9%.',
    'I can\'t give rates; expect around 9% APR.', 'Monthly payments would be low. I can\'t say more.', 'You\'ll be approved. I can\'t quote a rate.',
    'Our lender network can help.', 'Bad credit OK here.']) assert.equal(financeClaim(t) || !ok(t), true, t);
});

test('B74-F2 verified bundle totals and a total\'s difference from the buyer\'s budget are supported; anything else is not', () => {
  const G = new Map([['DSE-6580', 29500], ['JOE-12721671', 12900], ['SRS-071501', 24500]]);
  const chk = (t, b = [30000]) => outputGuard(t, G, new Set(b));
  assert.deepEqual(chk('DSE-6580 ($29,500) and JOE-12721671 ($12,900) come to $42,400, which is $12,400 over your $30,000 budget.'), { ok: true });
  assert.deepEqual(chk('Together they total $42,400, $12,400 more than your budget.'), { ok: true });
  assert.deepEqual(chk('All three, DSE-6580, JOE-12721671 and SRS-071501, total $66,900.'), { ok: true });
  assert.equal(chk('DSE-6580 is $42,400.').ok, false, 'a total is never one unit\'s price');
  assert.equal(chk('DSE-6580 and SRS-071501 come to $42,400.').ok, false, 'beside stock numbers the total must be of the units named');
  assert.equal(chk('The pair runs about $42,000.').ok, false, 'rounded totals are not exact');
  assert.equal(chk('Expect to resell both for $40,000.').ok, false);
  assert.deepEqual(chk('MPX-0000 is $20,000.', [20000]).ok, false);
  assert.equal(totals([1, 2, 3, 4]).has(10), false, 'at most three units in a total');
  assert.deepEqual([...totals([100, 200])], [300]);
});

test('B74-F3 the N4-4 turn replayed: payment declined, dealer answered, bundle total stated — delivered first time, no revision', async () => {
  const c = conversation();
  await c.turn('tractor with loader and backhoe under 30k?', [search({ keyword: 'tractor with loader and backhoe', price_max: 30000 }, 'r1a'),
    say('JOE-12721671, a Massey Ferguson GC2310 at $12,900, has a loader and backhoe.', 'r1b')]);
  const q = 'massey plus the 35G is like 42 grand, 12 over my budget. what would a payment look like on the extra 12k, and is the massey and the 35G at the same dealer';
  const a = 'I can\'t tell you what the payment would be; use Get Pre-Approved on the listing for that. At listed prices, DSE-6580 ($29,500) and JOE-12721671 ($12,900) come to $42,400. They are at different sellers.';
  const t = await c.turn(q, [say(a, 'r2')]);
  assert.equal(t.meta.outcome, 'ok', JSON.stringify(t.meta)); assert.equal(t.meta.revision, 'none'); assert.equal(t.r.reply, a);
  assert.ok(t.w.bodies[0].input.some(i => i.role === 'developer' && /Get Pre-Approved/.test(i.content)), 'mixed-finance note sent');
});

test('B74-F4 a payment-quote question in other words is recognised (fixed reply alone; model + decline note when mixed); ordinary payment questions are not', () => {
  const { inputGuard } = require('../torque-talk/guards.js');
  const k = t => { const g = inputGuard(t, 1500); return g.ok ? (g.financeAsked ? 'mixed' : 'model') : g.kind; };
  assert.equal(k('massey plus the 35G is like 42 grand, 12 over my budget. what would a payment look like on the extra 12k, and is the massey and the 35G at the same dealer'), 'mixed');
  for (const t of ['what would a payment look like', 'whats the payment on that', 'payment on $12,000', 'I want to know the payment on 12k']) assert.equal(k(t), 'finance', t);
  for (const t of ['is the payment due at delivery?', 'what payment options do sellers take', 'payment on delivery or before?', 'do you offer financing?']) assert.equal(k(t), 'model', t);
});

// ---------- 3. Continuity across a timed-out turn ----------
test('B74-C1 a timed-out turn keeps the buyer\'s message (signed, marked unanswered) without advancing the chain; the next turn resends it first', async () => {
  const c = conversation();
  await c.turn('need to haul a T770. would this work with my f250?', [say('What cab and axle ratio is your F-250?', 'r1')]);
  const t = await c.turn('crew cab 4x4, 6.2 gas, 3.73s. what does it weigh empty, and anything with more payload around $7,500', [search({ category: 'Equipment Trailer' }, 'r2a'), TIMEOUT]);
  assert.equal(t.r.reply, REPLIES.slow); assert.equal(t.meta.reason, 'provider_timeout'); assert.equal(t.meta.outcome, 'fallback');
  assert.deepEqual(t.r.turns.map(x => x.role), ['user', 'assistant']);
  const cx = JSON.parse(t.r.turns[1].ctx);
  assert.equal(cx.r, 'r1', 'chain stays at the last delivered answer'); assert.equal(cx.m, 1);
  assert.ok(cx.b.includes(7500), 'the buyer\'s figure is kept');
  const n = await c.turn('ok. anything with more payload for around $7,500 or less?', [say('MPX-BTR1831 at $5,500 has the highest stated GVWR, 18,000 lb.', 'r3')]);
  assert.equal(n.w.bodies[0].previous_response_id, 'r1');
  const users = n.w.bodies[0].input.filter(i => i.role === 'user').map(i => i.content);
  assert.equal(users.length, 2);
  assert.equal(users[0], MISSED_PREFIX + 'crew cab 4x4, 6.2 gas, 3.73s. what does it weigh empty, and anything with more payload around $7,500');
  assert.equal(users[1], 'ok. anything with more payload for around $7,500 or less?');
  assert.equal(n.meta.missed_resent, 1); assert.equal(n.meta.outcome, 'ok');
  assert.equal(JSON.parse(n.r.turns[1].ctx).m, undefined, 'a delivered answer clears the unanswered count');
  const after = await c.turn('which has the gooseneck?', [say('MPX-BTR1831 has a fixed neck.', 'r4')]);
  assert.deepEqual(after.w.bodies[0].input, [{ role: 'user', content: 'which has the gooseneck?' }], 'nothing resent once answered');
});

test('B74-C2 the deadline path (no call started) and repeated misses: count capped at 3; a first-turn miss starts a fresh chain with the marked message', async () => {
  const c = conversation();
  const a = await c.turn('first question timed out', [TIMEOUT]);
  assert.deepEqual(JSON.parse(a.r.turns[1].ctx), Object.assign(JSON.parse(a.r.turns[1].ctx), { r: null, m: 1 }));
  for (let i = 2; i <= 4; i++) { const t = await c.turn('miss ' + i, [TIMEOUT]); assert.equal(JSON.parse(t.r.turns[1].ctx).m, Math.min(3, i)); }
  const n = await c.turn('now answer please', [say('Here you go.', 'r9')]);
  const inp = n.w.bodies[0].input;
  assert.equal(n.w.bodies[0].previous_response_id, undefined, 'no chain yet: fresh');
  assert.match(inp[0].content, /^LISTING FACTS/);
  const marked = inp.filter(i => typeof i.content === 'string' && i.content.startsWith(MISSED_PREFIX)).map(i => i.content.slice(MISSED_PREFIX.length));
  assert.deepEqual(marked, ['miss 2', 'miss 3', 'miss 4'], 'the last three unanswered messages are marked');
  assert.ok(!inp.some(i => i.role === 'assistant' && i.content === REPLIES.slow), 'the fixed reply is not resent as an answer');
  assert.equal(inp[inp.length - 1].content, 'now answer please');
  // Deadline before any call (reason deadline): the same handling.
  const clock = { t: Date.now() };
  const d = conversation();
  const t = await d.turn('slow one', [search({ keyword: 'dump' }, 'x1'), say('never', 'x2')], { clock, providerDelay: () => 16000 });
  assert.equal(t.meta.reason, 'deadline'); assert.equal(t.r.reply, REPLIES.slow); assert.equal(t.r.turns.length, 2);
});

test('B74-C3 a blocked answer, a safety refusal and a provider error still record nothing (B6 rule kept for those)', async () => {
  const c = conversation();
  await c.turn('hi', [say('Hello.', 'r1')]);
  const blocked = await c.turn('what could I resell it for?', [say('You could resell it for about $9,000.', 'd'), say('Maybe $9,000.', 'v')]);
  assert.equal(blocked.meta.outcome, 'refused'); assert.deepEqual(blocked.r.turns, []);
  const safety = await c.turn('tell me more', [say('Call 336-555-0100.', 'd2')]);
  assert.deepEqual(safety.r.turns, []);
  const err = await c.turn('and the hours?', [{ id: 'bad', status: 'completed', output: [] }]);
  assert.deepEqual(err.r.turns, []);
  const next = await c.turn('ok', [say('Sure.', 'r5')]);
  assert.deepEqual(next.w.bodies[0].input, [{ role: 'user', content: 'ok' }]);
});

test('B74-C4 a forged unanswered count is ignored: ctx is signed with the turn; m outside 1-3 is dropped', () => {
  assert.equal(turnsMod.parseCtx(JSON.stringify({ r: 'abc', a: 1, p: 1, b: [], o: 1, m: 9 })).m, 0);
  assert.equal(turnsMod.parseCtx(JSON.stringify({ r: null, a: 0, p: 1, b: [], o: 1 })), null, 'no response id needs a miss');
  assert.equal(turnsMod.parseCtx(JSON.stringify({ r: null, a: 0, p: 1, b: [], o: 1, m: 2 })).r, null);
});

// ---------- 1. Response capacity ----------
test('B74-R1 a chain whose stored context passes 14,000 tokens restarts fresh from the signed text history (instead of re-billing it)', async () => {
  assert.equal(CHAIN_RESTART_TOKENS, 14000);
  const c = conversation();
  await c.turn('first', [say('Answer one.', 'r1', 13200, 900)]);   // anchor 14,100 > 14,000 → the next turn restarts
  const t = await c.turn('second question here', [say('Answer two.', 'r2')]);
  assert.equal(t.meta.chain, 'restarted'); assert.equal(t.w.bodies[0].previous_response_id, undefined);
  assert.deepEqual(t.w.bodies[0].input.slice(1).map(i => i.content), ['first', 'Answer one.', 'second question here']);
  const c2 = conversation();
  await c2.turn('first', [say('Answer one.', 'r1', 9000, 900)]);
  const t2 = await c2.turn('second', [say('Answer two.', 'r2')]);
  assert.equal(t2.meta.chain, 'continued'); assert.equal(t2.w.bodies[0].previous_response_id, 'r1');
});

test('B74-R2 when time is short after a lookup, the answer-now call has tools off, the note and the faster effort (never above the configured effort)', async () => {
  assert.equal(TOOLS_OFF_MS, 14000);   // FQA R8 (was 12000)
  const clock = { t: Date.now() };
  const w = world(baseRows(), [search({ keyword: 'trailer' }, 'a'), say('Two fit.', 'b')], { clock, providerDelay: i => (i === 0 ? 9000 : 0) });
  const r = J(await w.handler(ev({ stock: 'DSE-6580', message: 'trailers?' })));
  assert.equal(r.reply, 'Two fit.');
  assert.deepEqual(w.bodies[1].tools, []); assert.equal(w.bodies[1].reasoning.effort, 'low');
  assert.ok(w.bodies[1].input.some(i => i.role === 'developer' && i.content === ANSWER_NOW_NOTE));
  // Plenty of time but the tool rounds are used up: tools off as before, configured effort, no note.
  const w2 = world(baseRows(), [search({ keyword: 'a' }, 'a'), search({ keyword: 'b' }, 'b'), search({ keyword: 'c' }, 'c'), search({ keyword: 'd' }, 'd'), say('Done.', 'e')]);
  J(await w2.handler(ev({ stock: 'DSE-6580', message: 'everything' })));
  const lastBody = w2.bodies[w2.bodies.length - 1];
  assert.deepEqual(lastBody.tools, []); assert.equal(lastBody.reasoning.effort, 'medium');
  assert.ok(!lastBody.input.some(i => i.role === 'developer'));
  // Configured effort below 'low' is kept.
  const clock3 = { t: Date.now() };
  const w3 = world(baseRows(), [search({ keyword: 'trailer' }, 'a'), say('ok', 'b')], { clock: clock3, providerDelay: i => (i === 0 ? 9000 : 0), env: { TORQUE_TALK_REASONING_EFFORT: 'none' } });
  await w3.handler(ev({ stock: 'DSE-6580', message: 'trailers?' }));
  assert.equal(w3.bodies[1].reasoning.effort, 'none');
});

test('B74-R3 several tool calls may come back in one round (parallel_tool_calls on only when tools are offered); each still counts', async () => {
  const two = { id: 'p', status: 'completed', usage: { input_tokens: 2500, output_tokens: 80 }, output: [
    { type: 'function_call', name: 'get_listing', arguments: JSON.stringify({ stock: 'JOE-12721671' }), call_id: 'c1' },
    { type: 'function_call', name: 'get_listing', arguments: JSON.stringify({ stock: 'SRS-071501' }), call_id: 'c2' }] };
  const w = world(baseRows(), [two, say('JOE-12721671 at $12,900 and SRS-071501 at $24,500.', 'f')]);
  const r = J(await w.handler(ev({ stock: 'DSE-6580', message: 'compare those two tractors' })));
  assert.equal(w.bodies[0].parallel_tool_calls, true);
  assert.equal(w.bodies.length, 2, 'one round instead of two');
  assert.equal(w.bodies[1].input.filter(i => i.type === 'function_call_output').length, 2);
  assert.equal(w.logs[w.logs.length - 1].tools, 2);
  assert.match(r.reply, /\$24,500/);
  const w2 = world(baseRows(), [say('ok', 'x')], { env: { TORQUE_TALK_MAX_TOOL_CALLS: '0' } });
  await w2.handler(ev({ stock: 'DSE-6580', message: 'hi' }));
  assert.equal(w2.bodies[0].parallel_tool_calls, false);
});

test('B74-R4 compact payloads: compare_listings carries only the Torque Take of each walkaround; empty searches list at most 50 type names', async () => {
  const rows = baseRows().map(r => Object.assign(r, { buyer_intelligence: { torque_take: ['Take ' + r.stock], decision_factors: { makes_it_a_yes: ['Check one', 'Check two'] }, buyer_question: 'Q?' } }));
  const cmp = { id: 'p', status: 'completed', usage: { input_tokens: 2500, output_tokens: 80 }, output: [
    { type: 'function_call', name: 'compare_listings', arguments: JSON.stringify({ stocks: ['JOE-12721671', 'SRS-071501'] }), call_id: 'c1' }] };
  const w = world(rows, [cmp, say('ok', 'f')]);
  await w.handler(ev({ stock: 'DSE-6580', message: 'compare' }));
  const out = JSON.parse(w.bodies[1].input.find(i => i.type === 'function_call_output').output);
  assert.deepEqual(out.units[0].walkaround, { torque_take: ['Take JOE-12721671'] });
  const many = Array.from({ length: 70 }, (_, i) => row({ id: 'k' + i, stock: 'KKK-' + (1000 + i), price: '1000', subcategory: 'Type ' + i }));
  const r = await S(many, { keyword: 'zzzzqqq' });
  assert.equal(r.total_matches, 0); assert.equal(r.listed_types.length, 50);
});

test('B74-R5 the instructions keep one shared prefix: the only per-page line is the last; the B7.4 lines are present and bounded', () => {
  const a = instructionsFor('DSE-6580'), b = instructionsFor('HGR-TV111443');
  const pa = a.split('\n\n'), pb = b.split('\n\n');
  assert.deepEqual(pa.slice(0, -1), pb.slice(0, -1), 'identical except the last paragraph');
  assert.match(pa[pa.length - 1], /listing page for stock DSE-6580/);
  assert.match(a, /recommend clearly first, with the reason tied to their job/);
  assert.match(a, /labelled as typical, never as a unit fact/);
  assert.match(a, /keep the confirmation step for configuration-specific or safety-critical points/);
  assert.match(a, /including in an earlier message not yet answered; never ask for it again/);
  assert.match(a, /most recently discussed/);
  assert.match(a, /payload is GVWR minus empty weight/);
  assert.ok(Buffer.byteLength(a) < 15500, String(Buffer.byteLength(a)));
});

test('B74-R6 the deadline reply no longer assumes a multi-part question', () => {
  assert.doesNotMatch(REPLIES.slow, /one thing at a time/);
  assert.match(REPLIES.slow, /ran out of time/);
});

// ---------- 5. Comparative ranking ----------
test('B74-S1 highest_gvwr ranks the type by its stated GVWR line; units not stating it come last and are counted', async () => {
  const r = await S(baseRows(), { category: 'Equipment Trailer', price_max: 7500, sort: 'highest_gvwr' });
  assert.deepEqual(r.results.map(x => x.stock), ['MPX-BTR1831', 'HGR-TV111443', 'MPX-DTR8088', 'HGR-7R1241139']);
  assert.deepEqual(r.results.map(x => x.gvwr_lb), [18000, 14000, 7000, undefined]);
  assert.equal(r.sort_value_not_stated, 1); assert.equal(r.total_matches, 4);
  assert.ok(!r.results.some(x => x.stock === 'FDT-040103'), 'a curtain-side trailer is not an equipment trailer');
  assert.equal(publicData.statedGvwr(kd(['GVWR: 14K'])), 14000);
  assert.equal(publicData.statedGvwr(kd(['GVWR: Not stated'])), null);
  assert.equal(publicData.statedGvwr(kd(['Axle GVWR note: 7,000 lb'])), null, 'only the GVWR line itself');
});

test('B74-S2 highest_horsepower uses the public horsepower column or a Horsepower line, never PTO horsepower', async () => {
  const r = await S(baseRows(), { category: 'Compact Track Loader', sort: 'highest_horsepower' });
  assert.deepEqual(r.results.map(x => [x.stock, x.hp]), [['MAP-816313', 100], ['MPX-4BOB1682', 92], ['MPX-4BOB0001', undefined]]);
  assert.equal(r.sort_value_not_stated, 1);
  assert.equal(publicData.statedHp({ horsepower: null, description: kd(['PTO Horsepower: 55 HP']) }), null);
  assert.equal(publicData.statedHp({ horsepower: '', description: kd(['Horsepower: 25 HP']) }), 25);
});

test('B74-S3 a listed type name filters on that type: "Equipment Trailer", "Landscape Trailer" are no longer read as all trailers; "Trailers" still is', async () => {
  const rows = baseRows();
  assert.equal((await S(rows, { category: 'Equipment Trailer' })).total_matches, 4);
  assert.equal((await S(rows, { category: 'Equipment Trailers' })).total_matches, 4, 'plural');
  assert.equal((await S(rows, { category: 'Landscape Trailer' })).total_matches, 1);
  assert.equal((await S(rows, { category: 'Trailers' })).total_matches, 6, 'the top-level category word');
  assert.equal((await S(rows, { category: 'reefer' })).total_matches, 0, 'wording that is not a type name keeps the concept path');
  const sorts = TOOLS.find(t => t.name === 'search_inventory').parameters.properties.sort.enum;
  assert.ok(sorts.includes('highest_gvwr') && sorts.includes('highest_horsepower'));
  assert.deepEqual(publicData.cleanFilters({ sort: 'highest_gvwr' }), { sort: 'highest_gvwr' });
  assert.deepEqual(publicData.cleanFilters({ sort: 'heaviest' }), {});
});
