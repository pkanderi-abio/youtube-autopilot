// Groq (free tier) is the only model provider. Every text step — topic,
// script, SEO, fact-check, edit plan, relevance — is a chat completion.
// Pictures come from free stock and illustrations (freeVisuals.js), never a
// paid image or video model. https://console.groq.com/docs
//
// GROQ_API_KEY is required for a real run. Free-tier limits are per minute
// and per day (roughly 8k tokens/minute on gpt-oss-120b), so a 429 waits out
// Groq's Retry-After with more attempts than usual: a long-form script is
// ~8 large calls in a row. Same no-fallback rule as ever: a daily cap, a
// billing block, or a missing key fails the run.

import { bodyRetrySeconds, isTransientFetchError, resolveRetryDelayMs } from './retry.js';

const BASE = 'https://api.groq.com/openai/v1';

export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b';
export const MAX_ATTEMPTS = 8;
export const MAX_RETRY_AFTER_MS = 65_000;
// gpt-oss spends part of max_tokens on reasoning before it writes the JSON.
export const REASONING_HEADROOM = 1000;

export const usage = { inputTokens: 0, outputTokens: 0, requests: 0, stage: 'other', stages: {} };

export class LlmError extends Error {
  constructor(message, { status, retryable = false, credit = false, code } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.retryable = retryable;
    this.credit = credit;
    this.code = code;
  }
}

export function groqModel() {
  return process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL;
}

export function assertGroqConfigured() {
  if (!process.env.GROQ_API_KEY?.trim()) {
    throw new Error(
      'GROQ_API_KEY is not set. Create a free key at https://console.groq.com/keys and store it as the repo secret GROQ_API_KEY.'
    );
  }
}

// A billing/plan block is final: retrying will not lift it. A 429 rate
// limit (per minute) is retried; json_validate_failed is Groq rejecting the
// model's own malformed JSON in json_object mode, and a fresh sample usually
// parses.
// Groq's 429 bodies link to its billing page, so a "billing" match alone is
// not a block. The per-minute window (TPM/RPM) is retried; the per-day
// window (TPD/RPD) will not reset within any retry, so it is final.
export function classifyFailure(status, body) {
  const text = String(body || '');
  if (status === 429 && /per day \((?:TPD|RPD)\)/i.test(text)) return { retryable: false, credit: true };
  if (status === 429 && /rate limit reached|try again in/i.test(text)) return { retryable: true, credit: false };
  const credit = status === 402 || /insufficient[_\s-]?credits?|out of credits?|credit balance|payment required|spending[_\s-]?limit/i.test(text);
  if (credit) return { retryable: false, credit: true };
  if (status === 400 && /json_validate_failed/i.test(text)) return { retryable: true, credit: false };
  if (status === 429 || status === 408 || status >= 500) return { retryable: true, credit: false };
  return { retryable: false, credit: false };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function retryDelayMs(attempt, retryAfterHeader, maxRetryAfterMs = MAX_RETRY_AFTER_MS) {
  return resolveRetryDelayMs(attempt, retryAfterHeader, maxRetryAfterMs);
}

export { bodyRetrySeconds };

function handleFailure(res, path, text) {
  const kind = classifyFailure(res.status, text);
  const error = new LlmError(`[groq] ${path} ${res.status} ${text.slice(0, 300)}`, { status: res.status, ...kind });
  if (kind.credit) {
    error.message += ' — Groq daily or plan limit, see https://console.groq.com/settings/limits (this is not retried)';
  }
  return error;
}

// Retry-After header, else the "try again in 3.53s" in the body.
function waitBeforeRetry(attempt, res, text) {
  const retryAfter = res.headers?.get?.('retry-after') || bodyRetrySeconds(text);
  return retryDelayMs(attempt, retryAfter);
}

async function readBody(res) {
  if (typeof res.text === 'function') return res.text().catch(() => '');
  return '';
}

function buildRequest(path, body, apiKey) {
  return [`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180_000)
  }];
}

export async function callApi(path, {
  body,
  fetchImpl = fetch,
  sleep = defaultSleep,
  maxAttempts = MAX_ATTEMPTS
} = {}) {
  assertGroqConfigured();
  const attempts = Math.max(1, Number(maxAttempts) || MAX_ATTEMPTS);
  const apiKey = process.env.GROQ_API_KEY.trim();
  const [url, init] = buildRequest(path, body, apiKey);
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (error) {
      const retryable = isTransientFetchError(error);
      const causeCode = error?.cause?.code;
      last = new LlmError(`[groq] ${path} ${error.message}`, { retryable, code: causeCode });
      if (!retryable || attempt === attempts - 1) throw last;
      console.warn(`[groq] ${path} ${error.message} - retrying (${attempt + 1}/${attempts})`);
      await sleep(retryDelayMs(attempt));
      continue;
    }
    if (res.ok) return res.json();
    const text = await readBody(res);
    last = handleFailure(res, path, text);
    if (!last.retryable || attempt === attempts - 1) throw last;
    console.warn(`[groq] ${path} ${res.status} - retrying (${attempt + 1}/${attempts})`);
    await sleep(waitBeforeRetry(attempt, res, text));
  }
  throw last || new LlmError(`[groq] ${path} - no attempts made`, { retryable: false });
}

export function setUsageStage(stage) {
  usage.stage = stage || 'other';
}

export function usageLines() {
  return Object.entries(usage.stages).map(([name, stage]) => (
    `${name} ${stage.input}/${stage.output} (${stage.requests} req)`
  )).join('; ');
}

function recordTokens(data) {
  const input = data?.usage?.prompt_tokens || 0;
  const output = data?.usage?.completion_tokens || 0;
  usage.requests += 1;
  usage.inputTokens += input;
  usage.outputTokens += output;
  const stage = usage.stages[usage.stage] || { input: 0, output: 0, requests: 0 };
  stage.input += input;
  stage.output += output;
  stage.requests += 1;
  usage.stages[usage.stage] = stage;
}

// Strict json_schema support varies by Groq model, so the schema goes in the
// system prompt and the request uses plain JSON mode.
export function groqMessages(messages, schema) {
  if (!schema) return messages;
  const note = `\n\nThe JSON object must match this JSON Schema exactly:\n${JSON.stringify(schema)}`;
  const [first, ...rest] = messages;
  return first?.role === 'system'
    ? [{ ...first, content: `${first.content}${note}` }, ...rest]
    : [{ role: 'system', content: note.trim() }, ...messages];
}

export async function groqChat(messages, {
  maxTokens = 1500,
  temperature = 0.7,
  schema,
  model = groqModel(),
  reasoning = 'low',
  request = (path, body) => callApi(path, { body })
} = {}) {
  const reasons = /gpt-oss/i.test(model);
  const data = await request('/chat/completions', {
    model,
    messages: groqMessages(messages, schema),
    max_tokens: maxTokens + (reasons ? REASONING_HEADROOM : 0),
    temperature,
    ...(reasons ? { reasoning_effort: ['low', 'medium', 'high'].includes(reasoning) ? reasoning : 'low' } : {}),
    response_format: { type: 'json_object' }
  });
  recordTokens(data);
  const content = data.choices?.[0]?.message?.content;
  if (content == null || content === '') {
    throw new LlmError('[groq] chat returned no content', { retryable: false });
  }
  return typeof content === 'string' ? content : JSON.stringify(content);
}
