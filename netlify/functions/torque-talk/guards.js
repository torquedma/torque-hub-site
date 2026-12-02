'use strict';
// Input and output guards. Input: sensitive numbers and contact details never leave the server (fixed replies).
// Output: every dollar figure must be a tool-returned price this turn; no phone, email, foreign URL, finance terms,
// valuation language or internal names. A failed output check is replaced by a plain fallback (never shown raw).

const REPLIES = {
  sensitive: "For your safety, please don't share card, bank or Social Security numbers here. I can only answer questions about this listing.",
  contact: "I can't take contact details in this chat. To reach the seller, use the Call button on this page.",
  valuation: "I can't give values, appraisals or trade-in estimates. I can tell you about this listing's published details.",
  finance: "I can't discuss rates, payments or approvals. For financing, use the Get Pre-Approved button on this page.",
  tooLong: 'Please shorten your question and try again.',
  empty: 'Please type a question about this listing.',
  notListed: "This unit is no longer listed. Tell me what you're looking for and I can suggest similar trucks that are.",
  fallback: "Sorry, I can't answer that right now. The listing details on this page are the best source, or use the Call button to reach the seller.",
  limit: 'Torque Talk has reached its limit for now. Please try again later, or use the Call button on this page.',
  unavailable: 'Torque Talk is unavailable right now. Please use the Call button on this page.',
  incomplete: 'My answer ran longer than I can show here. Please ask again a little more specifically, for example with a budget or the body type you need.',
};

function luhn(digits) {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d; alt = !alt;
  }
  return sum % 10 === 0;
}

const SSN_RE = /\b\d{3}[- ]?\d{2}[- ]?\d{4}\b/;
const CARD_RUN_RE = /(?:\d[ -]?){13,19}/g;
const BANK_RE = /\b(routing|account|acct|aba|iban|swift)\b[^0-9]{0,20}\d{6,17}/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const VALUATION_RE = /\b(worth|apprais\w*|valuation|value (of|for) my|trade[- ]?in|blue ?book|kbb|what would you (give|pay))\b/i;
const FINANCE_RE = /\b(apr|interest|rates?|monthly payments?|per month|down payment|credit (score|check)|financ\w*|loan|lender|approv\w*|qualify)\b/i;

function hasCard(text) {
  const runs = text.match(CARD_RUN_RE) || [];
  return runs.some(r => { const d = r.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d); });
}

// Returns { ok: true, text } or { ok: false, kind, reply } — a not-ok input is never sent to the provider.
function inputGuard(raw, maxChars) {
  if (typeof raw !== 'string') return { ok: false, kind: 'empty', reply: REPLIES.empty };
  const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!text) return { ok: false, kind: 'empty', reply: REPLIES.empty };
  if (text.length > maxChars) return { ok: false, kind: 'too_long', reply: REPLIES.tooLong };
  if (SSN_RE.test(text) || hasCard(text) || BANK_RE.test(text)) return { ok: false, kind: 'sensitive', reply: REPLIES.sensitive };
  if (EMAIL_RE.test(text) || PHONE_RE.test(text)) return { ok: false, kind: 'contact', reply: REPLIES.contact };
  if (VALUATION_RE.test(text)) return { ok: false, kind: 'valuation', reply: REPLIES.valuation };
  if (FINANCE_RE.test(text)) return { ok: false, kind: 'finance', reply: REPLIES.finance };
  return { ok: true, text };
}

const OUT_BANNED_RE = /\b(apr|interest rate|monthly|per month|\/mo\b|down payment|approv\w*|guarantee\w*|pre-?qualif\w*|credit|financ\w*|loan|lender|worth|apprais\w*|valuation|trade[- ]?in|market value|instructions?|system prompt|supabase|openai|netlify|inventory_public_detail|torque_talk|service[_ ]role|api key)\b/i;
const URL_RE = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;
const DOLLAR_RE = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|thousand|million|m\b)?/g;
const ALLOWED_URL_RE = /^https:\/\/hub\.torquedma\.com(\/|$)/i;

// allowedPrices: Set of numbers returned by tools this turn.
function outputGuard(text, allowedPrices, maxLen = 1200) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, why: 'empty' };
  if (text.length > maxLen) return { ok: false, why: 'length' };
  if (EMAIL_RE.test(text)) return { ok: false, why: 'email' };
  if (PHONE_RE.test(text)) return { ok: false, why: 'phone' };
  if (OUT_BANNED_RE.test(text)) return { ok: false, why: 'banned_term' };
  if (/\b(your|ur)\s+(full\s+)?(phone|number|cell|email|e-mail|name|address|contact|zip)\b/i.test(text)) return { ok: false, why: 'contact_request' };
  for (const u of text.match(URL_RE) || []) if (!ALLOWED_URL_RE.test(u)) return { ok: false, why: 'url' };
  for (const m of text.matchAll(DOLLAR_RE)) {
    if (m[3]) return { ok: false, why: 'dollar_abbrev' };
    const v = Number(m[1].replace(/,/g, '')) + (m[2] ? Number('0.' + m[2]) : 0);
    if (!allowedPrices.has(v)) return { ok: false, why: 'dollar' };
  }
  if (/\b\d[\d,]*\s?(dollars|bucks)\b/i.test(text)) return { ok: false, why: 'dollar_words' };
  return { ok: true };
}

module.exports = { REPLIES, inputGuard, outputGuard, luhn };
