'use strict';
// Torque Talk B3, offline tests (synthetic data, mocked PostgREST, ledger and provider; no network, no keys).
// Covers: native Responses API completion status (completed / incomplete / failed / missing), no partial answer ever shown,
// no retry, tool calls from an incomplete response never executed, cost still settled; non-sensitive completion metadata
// (status, incomplete reason, reasoning tokens); output allowance 1,500 with the reconciled $0.0070 reservation;
// starter-business recommendation guidance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeHandler, instructionsFor } = require('../torque-talk/index.js');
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

function world(rows, provider, opts = {}) {
  const rest = restFetch(rows, opts);
  const bodies = []; const script = provider.slice(); const rpc = []; const logs = [];
  const ledgerPool = { async query(sql, params) {
    const f = /reserve\(/.test(sql) ? 'reserve' : 'settle'; rpc.push({ f, params });
    return { rows: [{ r: f === 'reserve' ? { ok: true, reservation: '11111111-1111-4111-8111-111111111111' } : { ok: true } }] };
  } };
  async function fetch(url, init) {
    if (url === 'https://api.openai.com/v1/responses') { bodies.push(JSON.parse(init.body)); const n = script.shift(); return resp(200, n || msg('ok')); }
    return rest(url, init);
  }
  const handler = makeHandler({ env: Object.assign({}, ENV, opts.env || {}), fetch, log: l => logs.push(JSON.parse(l)), ledgerPool });
  return { handler, bodies, rest, rpc, logs };
}
function ev(body) {
  return { httpMethod: 'POST', headers: { origin: ORIGIN, 'x-nf-client-connection-ip': '203.0.113.9', 'x-torque-talk-pass': PASS }, body: JSON.stringify(body) };
}
const J = r => JSON.parse(r.body || '{}');


const resp_ = (output, status, extra = {}) => Object.assign({ id: 'resp_fx', output, status, usage: { input_tokens: 900, output_tokens: 600, output_tokens_details: { reasoning_tokens: 410 } } }, extra);
const msgOut = text => [{ type: 'message', content: [{ type: 'output_text', text }] }];
const ROWS = [row({ stock: 'P-1', price: '$26,950' }), row({ id: 'x2', stock: 'D-1', price: '$10,500', category: 'Trucks', subcategory: 'Dump Truck' })];
const settleOf = w => w.rpc.find(c => c.f === 'settle').params;   // [reservation, valid, input, output, actual, outcome]
const metaOf = w => w.logs.filter(l => l.evt === 'torque_talk').pop();

test('B3-S1 incomplete (max_output_tokens) final answer: partial text NEVER shown; incomplete reply; cost settled; no retry', async () => {
  const partial = 'Here are five live options:\n- D-1 — dump truck, $10,500.\n- FDT-110';
  const w = world(ROWS, [resp_(msgOut(partial), 'incomplete', { incomplete_details: { reason: 'max_output_tokens' } })]);
  const r = J(await w.handler(ev({ stock: 'P-1', message: 'Can you recommend some starter landscape trucks?' })));
  assert.equal(r.reply, REPLIES.incomplete);
  assert.ok(!r.reply.includes('FDT-110') && !r.reply.includes('D-1'));
  assert.equal(w.bodies.length, 1, 'no automatic retry');
  const s = settleOf(w);
  assert.equal(s[1], true); assert.equal(s[2], 900); assert.equal(s[3], 600); assert.equal(s[5], 'fallback');
  const m = metaOf(w);
  assert.equal(m.status, 'incomplete'); assert.equal(m.incomplete_reason, 'max_output_tokens'); assert.equal(m.reasoning_tok, 410);
  assert.equal(m.reason, 'incomplete_max_output_tokens');
  // B7.4 (item 3): the partial text never enters the conversation; the buyer's message and the notice they saw do, marked as
  // unanswered (m: 1), so what the buyer said is resent with their next message. No chain existed yet (r: null).
  assert.equal(r.turns.length, 2);
  assert.deepEqual(r.turns.map(t => [t.role, t.text]), [['user', 'Can you recommend some starter landscape trucks?'], ['assistant', REPLIES.incomplete]]);
  assert.ok(!r.turns.some(t => /FDT-110|D-1/.test(t.text)), 'partial text never recorded');
  const cx = JSON.parse(r.turns[1].ctx); assert.equal(cx.r, null); assert.equal(cx.m, 1);
});

test('B3-S2 incomplete response carrying a tool call: the (possibly cut) call is never executed', async () => {
  const call = [{ type: 'function_call', name: 'search_inventory', arguments: '{"keyword":"landsc', call_id: 'c1' }];
  const w = world(ROWS, [resp_(call, 'incomplete', { incomplete_details: { reason: 'max_output_tokens' } })]);
  const r = J(await w.handler(ev({ stock: 'P-1', message: 'Starter landscape trucks?' })));
  assert.equal(r.reply, REPLIES.incomplete);
  assert.equal(w.bodies.length, 1);
  assert.equal(w.rest.calls.filter(q => q.includes('order=stock.asc')).length, 0, 'no marketplace search ran');
});

test('B3-S3 other non-completed statuses (content_filter, failed, missing) → generic fallback, never partial text', async () => {
  for (const [st, extra, why] of [['incomplete', { incomplete_details: { reason: 'content_filter' } }, 'incomplete_content_filter'],
    ['failed', {}, 'status_failed'], [undefined, {}, 'status_missing']]) {
    const body = resp_(msgOut('Partial answer that must not appear'), st, extra);
    if (st === undefined) delete body.status;
    const w = world(ROWS, [body]);
    const r = J(await w.handler(ev({ stock: 'P-1', message: 'Tell me about this truck' })));
    assert.equal(r.reply, REPLIES.fallback, why);
    assert.equal(metaOf(w).reason, why);
    assert.equal(settleOf(w)[5], 'fallback');
  }
});

test('B3-S4 completed turns: reply shown; status and summed reasoning tokens recorded; unknown reasoning → null', async () => {
  const tool = { id: 'resp_fx', output: [{ type: 'function_call', name: 'get_listing', arguments: '{"stock":"D-1"}', call_id: 'c1' }], status: 'completed',
    usage: { input_tokens: 800, output_tokens: 120, output_tokens_details: { reasoning_tokens: 100 } } };
  const w = world(ROWS, [tool, resp_(msgOut('D-1 is a dump truck listed at $10,500.'), 'completed')]);
  const r = J(await w.handler(ev({ stock: 'P-1', message: 'Compare to D-1' })));
  assert.equal(r.reply, 'D-1 is a dump truck listed at $10,500.');
  const m = metaOf(w);
  assert.equal(m.outcome, 'ok'); assert.equal(m.status, 'completed'); assert.equal(m.incomplete_reason, null); assert.equal(m.reasoning_tok, 510);
  const w2 = world(ROWS, [{ id: 'resp_fx', output: msgOut('It has a steel bed.'), status: 'completed', usage: { input_tokens: 900, output_tokens: 40 } }]);
  await w2.handler(ev({ stock: 'P-1', message: 'Bed?' }));
  assert.equal(metaOf(w2).reasoning_tok, null, 'provider did not report reasoning tokens');
  assert.ok(!JSON.stringify(w.logs).includes('dump truck listed'), 'metadata holds no reply text');
});

test('B3-L1 output allowance sent to the provider equals config (B4: 6,000); reservation reconciled (B4: $0.0216 per turn, ≤ $0.05 ledger max)', async () => {
  const CFG = loadConfig(ENV).cfg;
  assert.equal(CFG.maxOutputTokens, 6000);
  assert.ok(Math.abs(perCallWorstUsd(CFG) - (24000 * 0.10 + 6000 * 0.50) / 1e6) < 1e-12);
  assert.equal(turnReserveUsd(CFG), 0.0216);
  const w = world(ROWS, [resp_(msgOut('ok'), 'completed')]);
  await w.handler(ev({ stock: 'P-1', message: 'Hi' }));
  assert.equal(w.bodies[0].max_output_tokens, 6000);
  assert.equal(w.rpc.find(c => c.f === 'reserve').params.includes(0.0216), true, 'reserved $0.0216');
});

test('B3-I1 starter-business guidance: work-ready affordable units first; body/upfit/setup needs and cost stated plainly', () => {
  const s = instructionsFor('P-1');
  assert.match(s, /Put units that are ready to work first for a buyer starting out; say plainly when a unit needs a body, upfit or setup/);
  assert.match(s, /Do not estimate costs no listing states \(bodies, repairs, freight\); describe them in words/);
  assert.match(s, /Usually show three to five/);
  assert.match(REPLIES.incomplete, /ran longer than I can show/);
});
