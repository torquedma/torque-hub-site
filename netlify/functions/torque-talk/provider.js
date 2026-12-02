'use strict';
// OpenAI Responses API call. One attempt, no retry, hard timeout, store:false. Stateless: the full input is resent.
const OPENAI_URL = 'https://api.openai.com/v1/responses';

class ProviderError extends Error { constructor(code) { super(code); this.name = 'ProviderError'; this.code = code; } }

const TOOLS = [
  {
    type: 'function', name: 'get_listing', strict: true,
    description: 'Published facts for one live listing by stock number.',
    parameters: { type: 'object', additionalProperties: false, required: ['stock'], properties: { stock: { type: 'string' } } },
  },
  {
    type: 'function', name: 'search_inventory', strict: true,
    description: 'Search every live listing on the marketplace. Returns up to 5 best matches (keyword matches first, then lowest price) and the total number of matches. Use null for unused filters. keyword: body words (dump, flatbed, box, bucket, reefer, tractor) and/or the buyer\'s use (landscaping, tree service, equipment hauling); a use is expanded to suitable body types. Keep the buyer\'s budget and other stated limits in the filters.',
    parameters: {
      type: 'object', additionalProperties: false,
      required: ['keyword', 'make', 'category', 'year_min', 'year_max', 'price_min', 'price_max', 'mileage_max'],
      properties: {
        keyword: { type: ['string', 'null'] }, make: { type: ['string', 'null'] }, category: { type: ['string', 'null'] },
        year_min: { type: ['integer', 'null'] }, year_max: { type: ['integer', 'null'] },
        price_min: { type: ['integer', 'null'] }, price_max: { type: ['integer', 'null'] }, mileage_max: { type: ['integer', 'null'] },
      },
    },
  },
];

async function callModel(cfg, fetchImpl, { instructions, input, allowTools }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.providerTimeoutMs);
  let res;
  try {
    res = await fetchImpl(OPENAI_URL, {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Bearer ${cfg.openaiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model, instructions, input, store: false,
        max_output_tokens: cfg.maxOutputTokens,
        tools: allowTools ? TOOLS : [], parallel_tool_calls: false,
      }),
    });
  } catch (e) {
    throw new ProviderError(e && e.name === 'AbortError' ? 'provider_timeout' : 'provider_unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ProviderError('provider_status');
  const j = await res.json().catch(() => null);
  if (!j || !Array.isArray(j.output)) throw new ProviderError('provider_shape');
  const u = j.usage || {};
  const valid = Number.isInteger(u.input_tokens) && u.input_tokens >= 0 && Number.isInteger(u.output_tokens) && u.output_tokens >= 0;
  const usage = { valid, input: valid ? u.input_tokens : 0, output: valid ? u.output_tokens : 0 };
  const calls = j.output.filter(o => o.type === 'function_call');
  const text = j.output.filter(o => o.type === 'message').flatMap(o => o.content || [])
    .filter(c => c.type === 'output_text').map(c => c.text).join('').trim();
  return { calls, text, usage, raw: j.output };
}

module.exports = { callModel, TOOLS, ProviderError, OPENAI_URL };
