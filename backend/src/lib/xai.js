// xAI (Grok) is the only model provider. Text goes through the OpenAI-compatible
// chat completions API; stills go through the image generations API.
// https://docs.x.ai
//
// XAI_API_KEY is required for a real run. 429 and 5xx are retried with
// backoff. Insufficient credit (HTTP 402, or a billing message) is not
// retried — another attempt would fail the same way.

const BASE = 'https://api.x.ai/v1';

// List prices from https://docs.x.ai (grok-4.7 text, grok-imagine-image-2.0).
// Image guide lists $0.04/image; the models page says image generation starts
// at $0.02. The estimate uses $0.04 so a run's logged cost is an upper bound
// at 1k resolution. Reasoning tokens, when the API folds them into
// completion_tokens, are included in the output term.
export const PRICE = {
  inputPerMillion: 2,
  outputPerMillion: 6,
  perImage: 0.04
};

export const DEFAULT_TEXT_MODEL = 'grok-4.7';
export const DEFAULT_IMAGE_MODEL = 'grok-imagine-image-2.0';
export const DEFAULT_REASONING_EFFORT = 'low';
export const MAX_ATTEMPTS = 4;

export const usage = { inputTokens: 0, outputTokens: 0, images: 0, requests: 0 };

export function estimatedCostUsd() {
  return usage.inputTokens / 1e6 * PRICE.inputPerMillion
    + usage.outputTokens / 1e6 * PRICE.outputPerMillion
    + usage.images * PRICE.perImage;
}

export function textModel() {
  return process.env.GROK_MODEL || DEFAULT_TEXT_MODEL;
}

export function imageModel() {
  return process.env.GROK_IMAGE_MODEL || DEFAULT_IMAGE_MODEL;
}

export function reasoningEffort() {
  return process.env.GROK_REASONING_EFFORT || DEFAULT_REASONING_EFFORT;
}

export class XaiError extends Error {
  constructor(message, { status, retryable = false, credit = false } = {}) {
    super(message);
    this.name = 'XaiError';
    this.status = status;
    this.retryable = retryable;
    this.credit = credit;
  }
}

export function assertXaiConfigured() {
  if (!process.env.XAI_API_KEY?.trim()) {
    throw new Error(
      'XAI_API_KEY is not set. Create a key at https://console.x.ai and store it as the repo secret XAI_API_KEY.'
    );
  }
}

// HTTP 402 is xAI's insufficient-credits response. A billing phrase on any
// status is the same failure — retrying will not add credit.
export function classifyXaiFailure(status, body) {
  const text = String(body || '');
  const credit = status === 402 || /insufficient[_\s-]?credits?|out of credits?|credit balance|payment required|billing/i.test(text);
  if (credit) return { retryable: false, credit: true };
  if (status === 429 || status === 408 || status >= 500) return { retryable: true, credit: false };
  return { retryable: false, credit: false };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function retryDelayMs(attempt, retryAfterHeader) {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
    const when = Date.parse(retryAfterHeader);
    if (Number.isFinite(when)) return Math.min(Math.max(0, when - Date.now()), 30_000);
  }
  return Math.min(16_000, 1000 * 2 ** attempt);
}

async function readBody(res) {
  if (typeof res.text === 'function') return res.text().catch(() => '');
  return '';
}

export async function requestJson(path, body, {
  fetchImpl = fetch,
  sleep = defaultSleep,
  maxAttempts = MAX_ATTEMPTS
} = {}) {
  assertXaiConfigured();
  let last;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let res;
    try {
      res = await fetchImpl(`${BASE}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.XAI_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000)
      });
    } catch (error) {
      const retryable = error.name === 'TimeoutError' || error.name === 'AbortError' || error.name === 'TypeError';
      last = new XaiError(`[xai] ${path} ${error.message}`, { retryable });
      if (!retryable || attempt === maxAttempts - 1) throw last;
      console.warn(`[xai] ${path} ${error.message} - retrying (${attempt + 1}/${maxAttempts})`);
      await sleep(retryDelayMs(attempt));
      continue;
    }
    if (res.ok) return res.json();
    const text = await readBody(res);
    const kind = classifyXaiFailure(res.status, text);
    last = new XaiError(`[xai] ${path} ${res.status} ${text.slice(0, 300)}`, { status: res.status, ...kind });
    if (kind.credit) {
      last.message += ' — add credit at https://console.x.ai (this is not retried)';
    }
    if (!kind.retryable || attempt === maxAttempts - 1) throw last;
    const retryAfter = res.headers?.get?.('retry-after');
    console.warn(`[xai] ${path} ${res.status} - retrying (${attempt + 1}/${maxAttempts})`);
    await sleep(retryDelayMs(attempt, retryAfter));
  }
  throw last;
}

function recordTokens(data) {
  usage.requests += 1;
  usage.inputTokens += data?.usage?.prompt_tokens || data?.usage?.input_tokens || 0;
  usage.outputTokens += data?.usage?.completion_tokens || data?.usage?.output_tokens || 0;
}

export async function xaiChat(messages, {
  maxTokens = 1500,
  temperature = 0.7,
  schema,
  schemaName = 'result',
  request = requestJson
} = {}) {
  const response_format = schema
    ? { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } }
    : { type: 'json_object' };
  const data = await request('/chat/completions', {
    model: textModel(),
    messages,
    max_tokens: maxTokens,
    temperature,
    reasoning_effort: reasoningEffort(),
    response_format
  });
  recordTokens(data);
  const content = data.choices?.[0]?.message?.content;
  if (content == null || content === '') {
    throw new XaiError('[xai] chat returned no content', { retryable: false });
  }
  return typeof content === 'string' ? content : JSON.stringify(content);
}

async function downloadImage(url, fetchImpl) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      last = error;
      await defaultSleep(500 * (attempt + 1));
    }
  }
  throw new XaiError(`[xai] image download failed: ${last.message}`, { retryable: true });
}

export async function xaiImage(prompt, { aspectRatio = '16:9', request = requestJson, fetchImpl = fetch } = {}) {
  const data = await request('/images/generations', {
    model: imageModel(),
    prompt,
    n: 1,
    response_format: 'b64_json',
    aspect_ratio: aspectRatio,
    resolution: '1k'
  });
  const item = data.data?.[0];
  let buffer;
  if (item?.b64_json) buffer = Buffer.from(item.b64_json, 'base64');
  else if (item?.url) buffer = await downloadImage(item.url, fetchImpl);
  else throw new XaiError('[xai] image response had no image', { retryable: false });
  if (!buffer?.length) throw new XaiError('[xai] image response was empty', { retryable: false });
  usage.images += 1;
  usage.requests += 1;
  return buffer;
}
