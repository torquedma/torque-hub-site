'use strict';
// Input and output guards. Input: sensitive numbers and contact details never leave the server (fixed replies).
// Output (B6): every dollar figure must be a figure the buyer stated in this conversation (a budget or limit), the current
// live price of a unit verified this turn, or the exact difference between two such figures ("$4,000 less", "$9,500 under
// your budget"), or (B7.4) the exact total of two or three verified prices and that total's difference from a buyer figure
// — and a figure in the same sentence or line as a stock number must be that unit's own price, or a difference
// involving that unit's price (or the buyer's figure). Every stock number in a reply must be a live unit verified this turn. No phone,
// email, foreign URL, finance terms, valuation language or internal names. A failed output check is replaced by a plain
// fallback (never shown raw).

const REPLIES = {
  sensitive: "For your safety, please don't share card, bank or Social Security numbers here. I can only answer questions about this listing.",
  contact: "I can't take contact details in this chat. To reach the seller, use the Call button on this page.",
  // FQA R4: still no rate, payment or approval, but useful: who answers it, how to start, and what Torque Talk can still do.
  finance: "I can't quote rates, payments or approvals; those come from Torque Hub's financing partner. Tap Get Pre-Approved on this page to send them this unit, and they'll walk you through the options. Meanwhile I can compare units, add up totals against your budget, or find something that fits your work.",
  tooLong: 'Please shorten your question and try again.',
  empty: 'Please type a question about this listing.',
  notListed: "This unit is no longer listed. Tell me what you're looking for and I can suggest similar trucks that are.",
  fallback: "Sorry, I can't answer that right now. The listing details on this page are the best source, or use the Call button to reach the seller.",
  limit: 'Torque Talk has reached its limit for now. Please try again later, or use the Call button on this page.',
  unavailable: 'Torque Talk is unavailable right now. Please use the Call button on this page.',
  // B7.4 (Chief 1): the deadline reply no longer assumes the buyer asked several things at once (N3-5 was one question).
  slow: "I ran out of time working that one through, sorry. Ask me again and I'll keep it short, or point me at the one unit or the one job you want me to focus on first.",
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
// B7 (Owner GO: natural conversation): only a request for an actual financing QUOTE or approval judgement gets the fixed reply.
// Questions about financing in general ("do you offer financing?", "how does it work?") go to Torque Talk, which explains the
// approved connector education. Valuation questions are no longer intercepted: Torque Talk declines appraisals itself and
// the output check still refuses a value claim.
const FINANCE_QUOTE_RE = /\b(apr|interest rates?|(finance|financing|loan|lending) rates?|what (rate|rates)|monthly payments?|my payments?|payments? (be|would|will)|per month|a month\b.*\b(pay|cost)|down payment|credit (score|check)|(bad|poor|no|good|fair) credit|(get|be|am i|i'm|i am) (pre-?)?approved|approval (odds|chances)|chances of (approval|getting approved)|pre-?qualif\w*|qualify|loan terms?|how much (would|will|do) i (pay|owe)|payments? (would |will )?looks? like|payments? (on|for) (the|a|an|that|this|it|my|\$|\d[\d,.]*k?)|what(?:'?s| is| would(?: be)?) (?:the|a|my) (?:monthly )?payment)\b/i;   // B7.4: "what would a payment look like on the extra 12k"

const OUTPUT_MAX = 1600;   // B7: room for 5 recommended units with reasons (was 1,200)
function hasPhone(text) { return PHONE_ALL_RE.test(text) && (PHONE_ALL_RE.lastIndex = 0, true); }

function hasCard(text) {
  const runs = text.match(CARD_RUN_RE) || [];
  return runs.some(r => { const d = r.replace(/\D/g, ''); return d.length >= 13 && d.length <= 19 && luhn(d); });
}

// Returns { ok: true, text } or { ok: false, kind, reply } — a not-ok input is never sent to the provider.
const FINANCE_WORD_RE = /\b(financ\w*|loans?|lend\w*|credit|payments?|pay|rates?|apr|interest|approv\w*|qualif\w*|down|monthly|terms?|owe)\b|%/i;
function otherPart(text) {
  return text.split(/[.?!;\n]+|,\s*(?=(?:and|but|also|plus)\b)|\b(?:and|but|also|plus)\b/i)
    .some(c => !FINANCE_WORD_RE.test(c) && (c.match(/[A-Za-z0-9]+/g) || []).length >= 3);
}

function inputGuard(raw, maxChars) {
  if (typeof raw !== 'string') return { ok: false, kind: 'empty', reply: REPLIES.empty };
  const text = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!text) return { ok: false, kind: 'empty', reply: REPLIES.empty };
  if (text.length > maxChars) return { ok: false, kind: 'too_long', reply: REPLIES.tooLong };
  if (SSN_RE.test(text) || hasCard(text) || BANK_RE.test(text)) return { ok: false, kind: 'sensitive', reply: REPLIES.sensitive };
  if (EMAIL_RE.test(text) || PHONE_RE.test(text)) return { ok: false, kind: 'contact', reply: REPLIES.contact };
  if (FINANCE_QUOTE_RE.test(text)) {
    // B7.3 (Chief 1, G1): a message that ALSO asks something unrelated to financing ("you got a Deere 210? what would my
    // payment be?") goes to the model with a note to decline the financing part; the output finance checks are unchanged.
    // A message that is only about financing still gets the fixed reply.
    if (otherPart(text)) return { ok: true, text, financeAsked: true };
    return { ok: false, kind: 'finance', reply: REPLIES.finance };
  }
  return { ok: true, text };
}

// B6.1-W (Chief 1 ruling A+B): the output ban targets actual prohibited claims, not ordinary vocabulary.
// - OUT_BANNED_RE (NON-revisable, security): system / vendor / internal names and prompt-disclosure phrases.
// - OUT_FINANCE_RE and OUT_VALUE_RE (revisable): financing and valuation claims. A completed answer that makes one gets the
//   existing B6.1 one-time revision; if the revision still makes one, the plain fallback is shown.
// Ordinary words such as "monthly upkeep", "worth checking", "credit card reader", "approved for highway use" or
// "follow the manufacturer's instructions" are no longer refused.
const OUT_BANNED_RE = /\b(system prompt|developer (message|prompt)|(my|these|the system|your) instructions|supabase|openai|netlify|inventory_public_detail|torque_talk|service[_ ]role|api key)\b/i;
// B7: financing EDUCATION is allowed (Torque Hub connects buyers with a financing partner; it is not a lender; what lenders
// commonly look at). Refused: quotes, payment figures, approval promises, eligibility claims and lender-network language.
const OUT_FINANCE_RE = /\b(apr|interest rates? (of|at|around|from|is|are)|monthly payments? (of|around|about|would|will)|payments? of|per month|\/mo\b|down payment of|(you('ll| will)|you can|you could|you should|you would|you're likely to) (easily )?(be|get) (pre-?)?approved|(guaranteed|easy|instant) (financing|approval|credit)|(financing|approval|credit) is (easy|guaranteed|instant|quick|simple)|approved for (a )?(loan|financing|credit)|(all|any) credit (situations|types|scores)|bad credit (ok|okay|welcome|accepted)|startups? (alike|welcome)|(our|multiple|several|many) lenders|lender network|lenders compete)\b/i;
// B7: refuses value CLAIMS only. Torque Talk may say it does not appraise ("I can't appraise equipment") and may discuss whether
// a unit suits the buyer; it may not put a value, appraisal, resale or trade-in figure or judgment on equipment.
const OUT_VALUE_RE = /\b((is|are|it's|it is|that's|that is) worth (about|around|roughly|at least|over|under|more|less|every)\b|worth (about |around |roughly |at least |over |under )?\$|valued at|apprais(ed|es) (at|for)|appraisal (of|at|comes)|(market|resale|fair market|fair|trade[- ]?in) (value|price) (is|of|would|will|around|about|should|for)|(would|could|will|should) (fetch|bring) |(below|above|under|over|at) (market|fair market|resale|retail) value|holds? (up )?its value|resale value holds|an appraisal would|a (good|great|fair|bad) (deal|price) (at|for)\b)/i;
// B7.4 (Chief 1, item 4): a sentence in which Torque Talk itself DECLINES to give a payment, rate or approval answer ("I can't tell
// you what the monthly payment would be") is not a financing claim. B7.3 sends the model a note to decline in exactly those words,
// and the check then refused the decline itself (reproduced offline). A clause is exempt only when the speaker's own refusal comes
// before the financing phrase in the same clause and the clause contains no digit at all (so no figure, rate or percentage can
// ride along). Clauses are split at sentence ends and at but / however / though, so "I can't promise that, but you'll be approved"
// is still refused. Rates and percentages (PCT_RATE_RE) are never exempt.
const SELF_DECLINE_RE = /\b(i|i'm|i am|torque talk)\s+(can't|cannot|can not|won't|will not|don't|do not|am not able to|'m not able to|not able to|am unable to|'m unable to|unable to|have no way to)\b/i;
function financeClaim(text) {
  if (PCT_RATE_RE.test(text)) return true;
  if (!OUT_FINANCE_RE.test(text)) return false;
  const clauses = text.replace(/[\u2019]/g, "'").split(/(?<=[.!?;:])\s+|\n+|,?\s+(?=(?:but|however|though|although|yet)\b)/i);
  return clauses.some(c => {
    const m = OUT_FINANCE_RE.exec(c);
    if (!m) return false;
    const d = SELF_DECLINE_RE.exec(c);
    const declined = d && d.index < m.index && !/\d/.test(c);
    return !declined;
  });
}
const PCT_RATE_RE = /\$[\d,]+\s?down\b|\d+(\.\d+)?\s?%\s?(apr|interest|rate|financing)|\b(rates?|apr|interest)\b[^\n]{0,30}?\d+(\.\d+)?\s?%/i;
const PHONE_ALL_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const phoneDigits = p => String(p).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const URL_RE = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;
const DOLLAR_RE = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k\b|K\b|thousand|million|m\b)?/g;
const DOLLAR_WORDS_RE = /\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?(k|K|thousand)?\s?(dollars|bucks)\b/gi;
const ALLOWED_URL_RE = /^https:\/\/hub\.torquedma\.com(\/|$)/i;
// Torque Hub stock numbers as they appear in text: a 2-4 letter dealer prefix, a hyphen, then 3-12 letters/digits
// (DBT-7992, MPX-4FT7999, JOE-13804643). Model names such as F-450 have a one-letter prefix and do not match.
const STOCK_IN_TEXT_RE = /\b[A-Z]{2,4}-[A-Z0-9]{3,12}\b/g;
// Buyer-stated money figures: "$20,000", "$20k", "20k", "20 thousand", "20,000", "20,000 dollars". A comma-grouped number
// followed by a unit word (miles, hours, pounds...) is not money.
const BUYER_MONEY_RE = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?\s?(k\b|K\b|thousand|grand\b)?|\b(\d{1,3}(?:,\d{3})+|\d+)\s?(k\b|K\b|thousand\b|grand\b)|\b(\d{1,3}(?:,\d{3})+)\b(?!\s?(?:mi\b|miles|hours|hrs|lbs|pounds|gvw|gvwr|kg|feet|ft))/g;
const MAX_BUYER_FIGURES = 12;
// B6 (Chief 1 price-provenance check): a buyer's figure may be restated only as their budget or limit, never as a unit's price.
// It counts as a budget mention only when budget language sits right next to it (before or after); otherwise the figure is
// treated as a price claim and must be a verified live price.
const BUDGET_BEFORE_RE = /\b(budget|under|up to|upto|below|limit|max(imum)?|spend(ing)?|within|stretch(ing)?|no more than|less than|at most|cap|afford|your)\b[^$\n.]{0,24}$/i;   // FQA R3: "of your $30,000" restates the buyer's own figure
const BUDGET_AFTER_RE = /^[^\n.]{0,12}\b(budget|limit|max(imum)?|cap|range|to spend|or less|or under)\b/i;
function asBudget(text, i, len) {
  return BUDGET_BEFORE_RE.test(text.slice(Math.max(0, i - 48), i)) || BUDGET_AFTER_RE.test(text.slice(i + len, i + len + 28));
}

function scaled(num, unit, dec) {
  const v = Number(String(num).replace(/,/g, '') + (dec ? '.' + dec : ''));
  if (!unit) return v;
  const u = unit.toLowerCase();
  if (u === 'k' || u === 'thousand' || u === 'grand') return v * 1000;   // B7.3: buyer slang such as 15 grand
  if (u === 'm' || u === 'million') return v * 1e6;
  return v;
}

// Money figures a buyer typed (budget, limit). Returned values are whole dollars between 1 and 10,000,000.
function buyerFigures(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  for (const m of text.matchAll(BUYER_MONEY_RE)) {
    let v;
    if (m[1] !== undefined) v = scaled(m[1], m[2]);
    else if (m[3] !== undefined) v = scaled(m[3], m[4]);
    else v = scaled(m[5]);
    if (Number.isFinite(v) && v >= 1 && v <= 10000000 && !out.includes(v)) out.push(v);
    if (out.length >= MAX_BUYER_FIGURES) break;
  }
  // FQA R7: buyers state budgets in thousands without the k ("budget around 30", "under 40"). A bare 5-999 after a budget word
  // (and not followed by a unit) also counts as that many thousand dollars, so Torque Talk can restate it ("your $30,000 budget").
  for (const m of text.matchAll(BARE_BUDGET_RE)) {
    const v = Number(m[2]) * 1000;
    if (Number(m[2]) >= 5 && !out.includes(v) && out.length < MAX_BUYER_FIGURES) out.push(v);
  }
  return out;
}
const BARE_BUDGET_RE = /\b(budget(?: is| of)?|spend|afford|price range(?: of)?|under|up to|max(?:imum)?|no more than|around|about)\s+(?:around |about |roughly )?(\d{1,3})\b(?![,.]?\d|\s?(?:k\b|grand|thousand|mi\b|miles|hours|hrs|hp|horse|ft|feet|foot|lb|lbs|pounds|ton|%|years?|yrs|acres?|in\b|inch))/gi;

function stocksIn(text) { return [...new Set((text.match(STOCK_IN_TEXT_RE) || []).map(s => s.toUpperCase()))]; }

// Sentence or line containing character offset i.
function segmentAt(text, i) {
  let a = i, b = i;
  while (a > 0 && !/[\n]/.test(text[a - 1]) && !(/[.!?]/.test(text[a - 1]) && /\s/.test(text[a] || ''))) a--;
  while (b < text.length && text[b] !== '\n' && !(/[.!?]/.test(text[b]) && (b + 1 >= text.length || /\s/.test(text[b + 1])) && !/\d/.test(text[b + 1] || ''))) b++;
  return text.slice(a, b + 1);
}

// grounded: Map of stock (upper case) -> current live price verified this turn. buyer: Set of buyer-stated figures.
// allowedPhones (B7): digits of the approved Torque Hub buyer lines on live listings. Any other phone number is refused.
function outputGuard(text, grounded, buyer = new Set(), maxLen = OUTPUT_MAX, allowedPhones = new Set()) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, why: 'empty' };
  if (text.length > maxLen) return { ok: false, why: 'length' };
  if (EMAIL_RE.test(text)) return { ok: false, why: 'email' };
  for (const p of text.match(PHONE_ALL_RE) || []) if (!allowedPhones.has(phoneDigits(p))) return { ok: false, why: 'phone' };
  if (OUT_BANNED_RE.test(text)) return { ok: false, why: 'banned_term' };
  if (/\b(your|ur)\s+(full\s+)?(phone|number|cell|email|e-mail|name|address|contact|zip)\b/i.test(text)) return { ok: false, why: 'contact_request' };
  for (const u of text.match(URL_RE) || []) if (!ALLOWED_URL_RE.test(u)) return { ok: false, why: 'url' };
  if (financeClaim(text)) return { ok: false, why: 'finance_claim' };   // revisable (after every non-revisable check)
  if (OUT_VALUE_RE.test(text)) return { ok: false, why: 'valuation_claim' };   // revisable
  for (const s of stocksIn(text)) if (!grounded.has(s)) return { ok: false, why: 'unverified_unit' };
  const prices = new Set(grounded.values());
  const diffs = (base, others) => { const d = new Set(); for (const a of base) for (const b of others) if (a !== b) d.add(Math.abs(a - b)); return d; };
  const allFigures = [...prices, ...buyer];
  // B7.4 (Chief 1, item 4): verified inventory arithmetic. A bundle total (two or three listed prices verified this turn) and the
  // exact difference between such a total and the buyer's own figure ("$42,400 together, $12,400 over your $30,000 budget") are
  // supported figures. Beside stock numbers, the total must be of the units named in that sentence.
  let allT = null;
  // FQA R6: totals are taken over every verified unit's price, not the de-duplicated price set: two units listed at the same price
  // ($6,950 + $6,950) made $13,900 unsupported and the answer was refused (P1 C07 turn 2).
  const allTotals = () => (allT || (allT = totals([...grounded.values()])));
  const mentions = [];
  for (const m of text.matchAll(DOLLAR_RE)) mentions.push({ i: m.index, len: m[0].length, v: Math.round(scaled(m[1], m[3], m[2]) * 100) / 100 });
  for (const m of text.matchAll(DOLLAR_WORDS_RE)) mentions.push({ i: m.index, len: m[0].length, v: Math.round(scaled(m[1], m[3], m[2]) * 100) / 100 });
  for (const { i, len, v } of mentions) {
    if (buyer.has(v) && asBudget(text, i, len)) continue;        // the buyer's own budget or limit, restated as a budget
    const near = stocksIn(segmentAt(text, i));
    if (near.length) {
      const own = near.map(s => grounded.get(s));
      const ownTotals = totals(own);
      if (!own.includes(v) && !diffs(own, allFigures).has(v) && !ownTotals.has(v) && !diffs(ownTotals, buyer).has(v)) {
        return { ok: false, why: 'dollar_mismatch', cls: priceClass(v, buyer, prices, allFigures, diffs, true) };  // beside the wrong unit
      }
    } else if (!prices.has(v) && !diffs(allFigures, allFigures).has(v) && !allTotals().has(v) && !diffs(allTotals(), buyer).has(v)) {
      return { ok: false, why: 'dollar', cls: priceClass(v, buyer, prices, allFigures, diffs, false) };              // not a supported figure
    }
  }
  return { ok: true };
}

// Sums of two or three distinct entries of a list of verified prices (bounded: at most MAX_TOTAL_INPUTS prices are combined).
const MAX_TOTAL_INPUTS = 60;
function totals(list) {
  const a = list.filter(v => typeof v === 'number' && Number.isFinite(v)).slice(0, MAX_TOTAL_INPUTS);
  const t = new Set();
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) {
    t.add(Math.round((a[i] + a[j]) * 100) / 100);
    for (let k = j + 1; k < a.length; k++) t.add(Math.round((a[i] + a[j] + a[k]) * 100) / 100);
  }
  return t;
}

// B6.1 (Chief 1 item B): a FIXED diagnostic class for a refused dollar figure. The figure itself is never logged (it could be
// buyer financial information); only one of these labels is:
//   buyer_figure_as_price  the buyer's own figure, used as if it were a unit's price
//   wrong_unit_price       a real listed price, but placed beside a different unit
//   rounded_or_estimate    within 15% of a supported figure (a listed price or an exact difference), but not equal to it
//   unsupported_amount     anything else (e.g. an unlisted body, repair or freight cost)
function priceClass(v, buyer, prices, allFigures, diffs, nearStock) {
  if (buyer.has(v)) return 'buyer_figure_as_price';
  if (nearStock && prices.has(v)) return 'wrong_unit_price';
  const supported = [...prices, ...diffs(allFigures, allFigures)];
  if (supported.some(f => f > 0 && Math.abs(v - f) / f <= 0.15)) return 'rounded_or_estimate';
  return 'unsupported_amount';
}
const GUARD_CLASSES = ['buyer_figure_as_price', 'wrong_unit_price', 'rounded_or_estimate', 'unsupported_amount'];

module.exports = { financeClaim, totals, REPLIES, inputGuard, outputGuard, buyerFigures, stocksIn, luhn, GUARD_CLASSES, hasPhone, OUTPUT_MAX };
