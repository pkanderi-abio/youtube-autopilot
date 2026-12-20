// Gemini (free tier) is the only model provider. Every text step — topic,
// script, SEO, fact-check, edit plan, relevance — is a chat completion on
// Google's OpenAI-compatible endpoint. Pictures come from free stock and
// illustrations (freeVisuals.js), never a paid image or video model.
// https://ai.google.dev/gemini-api/docs/openai
//
// GEMINI_API_KEY is required for a real run. The free tier limits requests
// and tokens per minute, and requests per day (reset at midnight Pacific).
// Each model has its own daily limit, and gemini-3.8-flash allows only 20
// requests, so when one runs out the next model in the list takes over. A
// missing key, a billing block, or every model used up fails the run.

import { bodyRetrySeconds, isTransientFetchError, resolveRetryDelayMs } from './retry.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const MAX_ATTEMPTS = 4;

// Free models, in the order they are used. Flash-Lite leads because it answers
// in seconds; the larger ones are often overloaded on the free tier.
export const FREE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite'
];
// Gemini 3 and later always think, and thinking counts against max_tokens.
// Without this room the JSON is cut off. Unused tokens cost nothing.
export const THINKING_HEADROOM = 8000;

export const usage = { inputTokens: 0, outputTokens: 0, requests: 0, stage: 'other', stages: {}, models: new Set() };

// `credit` means a limit that waiting a minute will not lift: the daily
// quota or billing. Callers let it fail the run instead of working around it.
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

// GEMINI_MODEL goes first when it is set. The rest still back it up.
export function geminiModels() {
  return [...new Set([process.env.GEMINI_MODEL, ...FREE_MODELS].filter(Boolean))];
}

// Models that hit their daily limit, or no longer exist, during this run.
export const spentModels = new Set();

export function assertGeminiConfigured() {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    throw new Error(
      'GEMINI_API_KEY is not set. Create a free key at https://aistudio.google.com/apikey and store it as the repo secret GEMINI_API_KEY.'
    );
  }
}

// Google writes a 429 two ways: an error code (quota_exceeded is the daily
// limit, rate_limit_exceeded the per-minute one), or RESOURCE_EXHAUSTED with
// a quotaId such as "GenerateRequestsPerDay...". Both kinds of 429 mention
// billing in the message, so that word alone does not mean a block.
export function classifyFailure(status, body) {
  const text = String(body || '');
  const daily = status === 429 && /quota_exceeded|PerDay|per day|daily/i.test(text);
  if (daily || status === 402) return { retryable: false, credit: true };
  return { retryable: status === 429 || status === 408 || status >= 500, credit: false };
}

function failure(res, path, model, text) {
  const kind = classifyFailure(res.status, text);
  const error = new LlmError(`[gemini] ${model || path} ${res.status} ${text.slice(0, 600)}`, { status: res.status, ...kind });
  if (kind.credit) {
    error.message += ' — Gemini daily quota or billing limit, see https://aistudio.google.com/rate-limit (this is not retried)';
  }
  return error;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function callApi(path, { body, fetchImpl = fetch, sleep = defaultSleep } = {}) {
  assertGeminiConfigured();
  for (let attempt = 0; ; attempt++) {
    let error;
    let retryAfter;
    try {
      const res = await fetchImpl(`${BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.GEMINI_API_KEY.trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000)
      });
      if (res.ok) return await res.json();
      const text = await res.text().catch(() => '');
      error = failure(res, path, body?.model, text);
      retryAfter = res.headers?.get?.('retry-after') || bodyRetrySeconds(text);
    } catch (cause) {
      error = new LlmError(`[gemini] ${body?.model || path} ${cause.message}`, {
        retryable: isTransientFetchError(cause),
        code: cause?.cause?.code
      });
    }
    if (!error.retryable || attempt === MAX_ATTEMPTS - 1) throw error;
    console.warn(`${error.status ? `[gemini] ${body?.model || path} ${error.status}` : error.message} - retrying (${attempt + 1}/${MAX_ATTEMPTS})`);
    await sleep(resolveRetryDelayMs(attempt, retryAfter));
  }
}

export function setUsageStage(stage) {
  usage.stage = stage || 'other';
}

export function usageLines() {
  return Object.entries(usage.stages).map(([name, stage]) => (
    `${name} ${stage.input}/${stage.output} (${stage.requests} req)`
  )).join('; ');
}

function recordTokens(data, model) {
  usage.models.add(model);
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

// The schema goes in the system prompt and the request uses plain JSON mode,
// so callers can check the answer themselves and keep the usable part.
export function geminiMessages(messages, schema) {
  if (!schema) return messages;
  const note = `\n\nThe JSON object must match this JSON Schema exactly:\n${JSON.stringify(schema)}`;
  const [first, ...rest] = messages;
  return first?.role === 'system'
    ? [{ ...first, content: `${first.content}${note}` }, ...rest]
    : [{ role: 'system', content: note.trim() }, ...messages];
}

// Ask each model in turn. The next one is tried when a model is out of its
// daily requests, gone, or still overloaded after its retries. A bad key or a
// billing block would fail the same way on all of them, so those stop here.
async function askModels(body, request, skipModels = []) {
  const available = geminiModels().filter((model) => !spentModels.has(model));
  const preferred = skipModels.length ? available.filter((model) => !skipModels.includes(model)) : available;
  const models = preferred.length ? preferred : available;
  let last = new LlmError('[gemini] every free model is out of requests for today, see https://aistudio.google.com/rate-limit', { credit: true });
  for (const model of models) {
    try {
      const data = await request('/chat/completions', { model, ...body });
      recordTokens(data, model);
      return { data, model };
    } catch (error) {
      const spent = (error.status === 429 && error.credit) || error.status === 404;
      if (!spent && !error.retryable) throw error;
      if (spent) spentModels.add(model);
      last = error;
      console.warn(`[gemini] ${model} ${error.status === 404 ? 'is not available' : spent ? 'is out of requests for today' : 'is not answering'} - trying the next model`);
    }
  }
  throw last;
}

// No temperature: Gemini 3.6 and later ignore it, and Google says to leave it out.
export async function geminiChat(messages, {
  maxTokens = 1500,
  schema,
  skipModels = [],
  onModel,
  request = (path, body) => callApi(path, { body })
} = {}) {
  const { data, model } = await askModels({
    messages: geminiMessages(messages, schema),
    max_tokens: maxTokens + THINKING_HEADROOM,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' }
  }, request, skipModels);
  onModel?.(model);
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  if (!content) {
    throw new LlmError(`[gemini] chat returned no content (finish reason: ${choice?.finish_reason || 'none'})`);
  }
  if (choice.finish_reason === 'length') {
    console.warn('[gemini] the answer hit the token limit and may be cut off');
  }
  return content;
}
