// Gemini (free tier) is the only model provider. Every text step — topic,
// script, SEO, fact-check, edit plan, relevance — is a chat completion on
// Google's OpenAI-compatible endpoint. Pictures come from free stock and
// illustrations (freeVisuals.js), never a paid image or video model.
// https://ai.google.dev/gemini-api/docs/openai
//
// GEMINI_API_KEY is required for a real run. The free tier limits requests
// and tokens per minute, and requests per day (reset at midnight Pacific). A
// per-minute 429 waits and tries again. The daily limit, a billing block, or
// a missing key fails the run: there is no fallback provider.

import { bodyRetrySeconds, isTransientFetchError, resolveRetryDelayMs } from './retry.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const MAX_ATTEMPTS = 8;

export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
// Gemini 3 and later always think, and thinking counts against max_tokens.
// Without this room the JSON is cut off. Unused tokens cost nothing.
export const THINKING_HEADROOM = 8000;

export const usage = { inputTokens: 0, outputTokens: 0, requests: 0, stage: 'other', stages: {} };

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

export function geminiModel() {
  return process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
}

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

function failure(res, path, text) {
  const kind = classifyFailure(res.status, text);
  const error = new LlmError(`[gemini] ${path} ${res.status} ${text.slice(0, 600)}`, { status: res.status, ...kind });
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
      error = failure(res, path, text);
      retryAfter = res.headers?.get?.('retry-after') || bodyRetrySeconds(text);
    } catch (cause) {
      error = new LlmError(`[gemini] ${path} ${cause.message}`, {
        retryable: isTransientFetchError(cause),
        code: cause?.cause?.code
      });
    }
    if (!error.retryable || attempt === MAX_ATTEMPTS - 1) throw error;
    console.warn(`[gemini] ${path} ${error.status || error.message} - retrying (${attempt + 1}/${MAX_ATTEMPTS})`);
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

// No temperature: Gemini 3.6 and later ignore it, and Google says to leave it out.
export async function geminiChat(messages, {
  maxTokens = 1500,
  schema,
  model = geminiModel(),
  request = (path, body) => callApi(path, { body })
} = {}) {
  const payload = {
    model,
    messages: geminiMessages(messages, schema),
    max_tokens: maxTokens + THINKING_HEADROOM,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' }
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const data = await request('/chat/completions', payload);
    recordTokens(data);
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    if (content) {
      if (choice.finish_reason === 'length') {
        console.warn('[gemini] the answer hit the token limit and may be cut off');
      }
      return content;
    }
    const reason = choice?.finish_reason || 'none';
    const retryable = !/content_filter|safety|recitation/i.test(reason);
    if (!retryable || attempt === 1) {
      throw new LlmError(`[gemini] chat returned no content (finish reason: ${reason})`, { retryable });
    }
    console.warn(`[gemini] chat returned no content (finish reason: ${reason}) - retrying once`);
  }
}
