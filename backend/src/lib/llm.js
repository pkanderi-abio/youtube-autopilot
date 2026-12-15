// JSON-in, JSON-out text generation. The only provider is Groq (groq.js).
//
// Load-bearing decision kept from the old pipeline: NO template fallback.
// A templated "{topic} in {niche}" video once got published when the LLM
// was down; failing the run (and skipping that publish slot) is better.
// An unreadable edit plan is the one exception, and it falls back to the
// deterministic cut inside editPlan.js — still no second model.
//
// MOCK_AI=1 short-circuits to the caller-supplied `mock()` so the whole
// pipeline can be exercised offline (see `npm run mock`).
import { groqChat, groqModel, usage } from './groq.js';
import { cached } from './llmCache.js';

export const MOCK = process.env.MOCK_AI === '1';

const DEFAULT_SYSTEM = 'You are a careful YouTube writer. Always reply with a single valid JSON object and nothing else.';

function scanJson(text, onPlain) {
  let inString = false;
  let escaped = false;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    out = onPlain(out, ch, text, i);
  }
  return out;
}

// A truncated array or a missing comma between objects is the usual way a
// relevance answer fails JSON.parse ("Expected ',' or ']' after array element").
function repairJsonValue(text) {
  const withCommas = scanJson(text, (out, ch, source, index) => {
    let next = out + ch;
    if (ch !== '}' && ch !== ']') return next;
    let cursor = index + 1;
    while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
    const ahead = source[cursor];
    if (ahead === '{' || ahead === '[' || ahead === '"') next += ',';
    return next;
  });
  let curly = 0;
  let square = 0;
  scanJson(withCommas, (out, ch) => {
    if (ch === '{') curly += 1;
    else if (ch === '}') curly = Math.max(0, curly - 1);
    else if (ch === '[') square += 1;
    else if (ch === ']') square = Math.max(0, square - 1);
    return out + ch;
  });
  return `${withCommas}${']'.repeat(square)}${'}'.repeat(curly)}`.replace(/,\s*([}\]])/g, '$1');
}

// Models occasionally wrap JSON in ``` fences, add prose around it, or put
// raw newlines/tabs inside string values. Repair the common cases.
export function parseJsonLoose(text) {
  let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) t = t.slice(start, end + 1);
  const fail = (error) => {
    const wrapped = new SyntaxError(error.message);
    wrapped.raw = String(text);
    throw wrapped;
  };
  try {
    return JSON.parse(t);
  } catch (firstError) {
    // escape raw control chars that appear inside string literals
    let out = '';
    let inString = false;
    let escaped = false;
    for (const ch of t) {
      if (inString) {
        if (escaped) { escaped = false; out += ch; continue; }
        if (ch === '\\') { escaped = true; out += ch; continue; }
        if (ch === '"') { inString = false; out += ch; continue; }
        if (ch === '\n') { out += '\\n'; continue; }
        if (ch === '\r') continue;
        if (ch === '\t') { out += '\\t'; continue; }
        out += ch;
      } else {
        if (ch === '"') inString = true;
        out += ch;
      }
    }
    const stripped = out.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(stripped);
    } catch {
      try {
        return JSON.parse(repairJsonValue(stripped));
      } catch {
        fail(firstError);
      }
    }
  }
}

export async function completeJSON(prompt, {
  system = DEFAULT_SYSTEM,
  maxTokens = 1500,
  temperature = 0.8,
  schema,
  schemaName,
  model,
  reasoning,
  mock
} = {}) {
  if (MOCK) {
    if (!mock) throw new Error('MOCK_AI=1 but this call has no mock');
    return mock();
  }
  const messages = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
  const options = { maxTokens, temperature, schema, model: model || groqModel(), reasoning };
  return cached({ messages, options }, usage.stage, async () => parseJsonLoose(await groqChat(messages, options)));
}
