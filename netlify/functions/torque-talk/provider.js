'use strict';
// OpenAI Responses API call. One attempt, no retry, hard timeout. B6 (Chief 1 native-architecture ruling, Owner retention
// decision): store:true with previous_response_id chaining — OpenAI keeps the conversation (messages, tool calls and outputs,
// reasoning) as application state for its default 30-day retention, so each call sends only the new items.
const OPENAI_URL = 'https://api.openai.com/v1/responses';

class ProviderError extends Error { constructor(code) { super(code); this.name = 'ProviderError'; this.code = code; } }

const TOOLS = [
  {
    type: 'function', name: 'get_listing', strict: true,
    description: 'Published facts for one live listing by stock number: specs, price, description, the published Walkaround and the seller\'s Torque Hub phone line.',
    parameters: { type: 'object', additionalProperties: false, required: ['stock'], properties: { stock: { type: 'string' } } },
  },
  {
    type: 'function', name: 'search_inventory', strict: true,
    description: 'Search every live listing on Torque Hub. Returns 5 matches per page (keyword matches first, then lowest price), the total number of matches and has_more. Use null for unused filters. keyword: body or type words (dump, flatbed, box, bucket, reefer, tractor, excavator, enclosed) and/or the buyer\'s use (landscaping, tree service, equipment hauling); a use is expanded to suitable body types. make: manufacturer. keyword may also hold a model (F550, NPR, T880). category: equipment type or subtype as listed (Dump Truck, Box Truck, Car Hauler Trailer, Tractor, Excavator, Forklift...). dealer: a seller name or stock prefix. transmission: automatic or manual (units whose listing does not state it are counted as transmission_not_stated, not shown; tell the buyer how many). sort: price_low (default), price_high, newest, lowest_miles, lowest_hours, highest_gvwr or highest_horsepower (units not stating the value come last; gvwr_lb and hp shown when stated). page: 2, 3... for more results of the same search. A search that finds nothing returns listed_types, the marketplace\'s own type names. Keep the buyer\'s budget and other stated limits in the filters.',
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['keyword', 'make', 'category', 'dealer', 'transmission', 'sort', 'year_min', 'year_max', 'price_min', 'price_max', 'mileage_max', 'page'],
      properties: {
        keyword: { type: ['string', 'null'] }, make: { type: ['string', 'null'] }, category: { type: ['string', 'null'] }, dealer: { type: ['string', 'null'] }, transmission: { type: ['string', 'null'] }, sort: { type: ['string', 'null'], enum: ['price_low', 'price_high', 'newest', 'lowest_miles', 'lowest_hours', 'highest_gvwr', 'highest_horsepower', null] },
        year_min: { type: ['integer', 'null'] }, year_max: { type: ['integer', 'null'] },
        price_min: { type: ['integer', 'null'] }, price_max: { type: ['integer', 'null'] }, mileage_max: { type: ['integer', 'null'] },
        page: { type: ['integer', 'null'] },
      },
    },
  },
  {
    type: 'function', name: 'compare_listings', strict: true,
    description: 'Published facts for two to four live listings at once, for side-by-side comparison (description shortened). stocks: stock numbers.',
    parameters: { type: 'object', additionalProperties: false, required: ['stocks'], properties: { stocks: { type: 'array', items: { type: 'string' }, maxItems: 4 } } },
  },
  {
    type: 'function', name: 'get_seller', strict: true,
    description: 'A Torque Hub seller\'s approved profile (what they sell, location, hours) plus live numbers: units listed now, most-listed types and makes, price range and their Torque Hub buyer phone line. name: seller name, a distinctive word (DeBary, HGR, Joe\'s) or a stock number/prefix.',
    parameters: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } },
  },
  {
    type: 'function', name: 'get_buying_guide', strict: true,
    description: 'Torque Hub\'s buying guide for an equipment type: what decides fit, condition points to inspect, and the questions serious buyers ask, plus the cross-category basics. category: the type (Dump Truck, Box Truck, Cab & Chassis, Car Hauler Trailer, Tractor, Excavator, Forklift...).',
    parameters: { type: 'object', additionalProperties: false, required: ['category'], properties: { category: { type: 'string' } } },
  },
];

// B4.1: timeoutMs (optional) is the turn's remaining budget; the call (headers and body) is aborted at the earlier of
// providerTimeoutMs and that budget. An abort is a provider_timeout: usage is unknown, so the full reservation is kept.
// B7.4: effort (optional) overrides the configured reasoning effort for this call (used only to answer faster when time is short).
// Tool calls may come back several in one round (parallel_tool_calls), so a turn needs fewer rounds, each of which re-bills the
// whole stored context; every call still counts against maxToolCalls.
async function callModel(cfg, fetchImpl, { instructions, input, allowTools, timeoutMs, previousResponseId, effort }) {
  const ms = Math.min(cfg.providerTimeoutMs, Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : cfg.providerTimeoutMs);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  let res, j;
  try {
    try {
      res = await fetchImpl(OPENAI_URL, {
        method: 'POST',
        signal: ctl.signal,
        headers: { Authorization: `Bearer ${cfg.openaiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.model, instructions, input, store: true,
          ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
          max_output_tokens: cfg.maxOutputTokens, reasoning: { effort: effort || cfg.reasoningEffort },
          tools: allowTools ? TOOLS : [], parallel_tool_calls: !!allowTools,
        }),
      });
    } catch (e) {
      throw new ProviderError(ctl.signal.aborted || (e && e.name === 'AbortError') ? 'provider_timeout' : 'provider_unreachable');
    }
    if (!res.ok) throw new ProviderError('provider_status');
    j = await res.json().catch(() => null);
    if (ctl.signal.aborted) throw new ProviderError('provider_timeout');
  } finally {
    clearTimeout(timer);
  }
  if (!j || !Array.isArray(j.output) || typeof j.id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(j.id)) throw new ProviderError('provider_shape');
  const u = j.usage || {};
  const valid = Number.isInteger(u.input_tokens) && u.input_tokens >= 0 && Number.isInteger(u.output_tokens) && u.output_tokens >= 0;
  const rt = u.output_tokens_details && u.output_tokens_details.reasoning_tokens;
  const usage = { valid, input: valid ? u.input_tokens : 0, output: valid ? u.output_tokens : 0,
    reasoning: Number.isInteger(rt) && rt >= 0 ? rt : null };
  // B3: native Responses API completion status. Only 'completed' output may be used as-is. 'incomplete' (e.g. reason
  // max_output_tokens or content_filter) means the text or tool-call arguments may be cut off; any other or missing status is
  // not a usable answer. Usage is still returned so the turn's cost is settled.
  const status = typeof j.status === 'string' ? j.status : 'missing';
  const reason = j.incomplete_details && typeof j.incomplete_details.reason === 'string' ? j.incomplete_details.reason.slice(0, 40) : null;
  const calls = j.output.filter(o => o.type === 'function_call');
  const text = j.output.filter(o => o.type === 'message').flatMap(o => o.content || [])
    .filter(c => c.type === 'output_text').map(c => c.text).join('').trim();
  return { id: j.id, calls, text, usage, status, incompleteReason: reason };
}

module.exports = { callModel, TOOLS, ProviderError, OPENAI_URL };
