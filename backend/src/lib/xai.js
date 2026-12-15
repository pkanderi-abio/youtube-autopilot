// xAI (Grok) is the only model provider. Text uses chat completions, stills
// use image generations, and motion uses the async video generations API.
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

// https://docs.x.ai/developers/pricing — dollars per second of output, plus the
// source-image fee for image-to-video. 1080p is absent on grok-imagine-video.
export const VIDEO_RATES = {
  'grok-imagine-video-1.5': { '480p': 0.08, '720p': 0.14, '1080p': 0.25, image: 0.01 },
  'grok-imagine-video-1.5-lite': { '480p': 0.02, '720p': 0.03, '1080p': 0.14, image: 0.01 },
  'grok-imagine-video': { '480p': 0.05, '720p': 0.07, image: 0.002 }
};

export const DEFAULT_TEXT_MODEL = 'grok-4.7';
export const DEFAULT_IMAGE_MODEL = 'grok-imagine-image-2.0';
export const DEFAULT_VIDEO_MODEL = 'grok-imagine-video-1.5-lite';
export const DEFAULT_VIDEO_RESOLUTION = '720p';
export const DEFAULT_REASONING_EFFORT = 'low';
export const MAX_ATTEMPTS = 4;
export const VIDEO_POLL_INTERVAL_MS = 5_000;
export const VIDEO_POLL_TIMEOUT_MS = 8 * 60 * 1000;
export const VIDEO_MIN_SECONDS = 1;
export const VIDEO_MAX_SECONDS = 15;

export const usage = {
  inputTokens: 0, outputTokens: 0, images: 0, requests: 0,
  videoSeconds: 0, videoImages: 0, videoUsd: 0,
  textUsd: 0,
  stage: 'other',
  stages: {}
};

// Public text rates, https://docs.x.ai/developers/pricing (December 2026).
// grok-4.3 is the cheapest text model on that list. There is no mini model.
export const TEXT_RATES = {
  'grok-4.7': { input: 2, output: 6 },
  'grok-4.6': { input: 2, output: 6 },
  'grok-4.5': { input: 2, output: 6 },
  'grok-4.3': { input: 1.25, output: 2.5 }
};

export const DEFAULT_RELEVANCE_MODEL = 'grok-4.3';

export function textRate(model = textModel()) {
  return TEXT_RATES[model] || TEXT_RATES[DEFAULT_TEXT_MODEL];
}

export function relevanceModel() {
  return process.env.GROK_RELEVANCE_MODEL || DEFAULT_RELEVANCE_MODEL;
}

export function setUsageStage(stage) {
  usage.stage = stage || 'other';
}

export function estimatedCostUsd() {
  const tokenUsd = usage.textUsd || (
    usage.inputTokens / 1e6 * PRICE.inputPerMillion
    + usage.outputTokens / 1e6 * PRICE.outputPerMillion
  );
  return tokenUsd + usage.images * PRICE.perImage + usage.videoUsd;
}

export function usageLines() {
  return Object.entries(usage.stages).map(([name, stage]) => (
    `${name} ${stage.input}/${stage.output} ($${stage.usd.toFixed(3)})`
  )).join('; ');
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

export function videoModel() {
  return process.env.GROK_VIDEO_MODEL || DEFAULT_VIDEO_MODEL;
}

export function videoResolution() {
  const value = String(process.env.GROK_VIDEO_RESOLUTION || DEFAULT_VIDEO_RESOLUTION).toLowerCase();
  return ['480p', '720p', '1080p'].includes(value) ? value : DEFAULT_VIDEO_RESOLUTION;
}

export function videoRate(model = videoModel(), resolution = videoResolution()) {
  const table = VIDEO_RATES[model];
  if (!table || table[resolution] == null) {
    const fallback = VIDEO_RATES[DEFAULT_VIDEO_MODEL];
    return { perSec: fallback[resolution] ?? fallback['720p'], perImage: fallback.image, known: false };
  }
  return { perSec: table[resolution], perImage: table.image, known: true };
}

export function clipRequestSeconds(sceneSeconds) {
  const rounded = Math.round(Number(sceneSeconds) || 0);
  if (!Number.isFinite(rounded)) return VIDEO_MIN_SECONDS;
  return Math.min(VIDEO_MAX_SECONDS, Math.max(VIDEO_MIN_SECONDS, rounded));
}

function recordVideo(seconds, { image = false, model, resolution } = {}) {
  const rate = videoRate(model, resolution);
  const billed = Math.max(0, Number(seconds) || 0);
  usage.videoSeconds += billed;
  usage.requests += 1;
  if (image) usage.videoImages += 1;
  usage.videoUsd += billed * rate.perSec + (image ? rate.perImage : 0);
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

export async function callApi(path, {
  method = 'POST',
  body,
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
        method,
        headers: {
          Authorization: `Bearer ${process.env.XAI_API_KEY}`,
          ...(body == null ? {} : { 'Content-Type': 'application/json' })
        },
        ...(body == null ? {} : { body: JSON.stringify(body) }),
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

export function requestJson(path, body, opts = {}) {
  return callApi(path, { ...opts, method: 'POST', body });
}

export function getJson(path, opts = {}) {
  return callApi(path, { ...opts, method: 'GET' });
}

function recordTokens(data, model) {
  const input = data?.usage?.prompt_tokens || data?.usage?.input_tokens || 0;
  const output = data?.usage?.completion_tokens || data?.usage?.output_tokens || 0;
  const rate = textRate(model);
  const usd = input / 1e6 * rate.input + output / 1e6 * rate.output;
  usage.requests += 1;
  usage.inputTokens += input;
  usage.outputTokens += output;
  usage.textUsd += usd;
  const stage = usage.stages[usage.stage] || { input: 0, output: 0, requests: 0, usd: 0 };
  stage.input += input;
  stage.output += output;
  stage.requests += 1;
  stage.usd += usd;
  usage.stages[usage.stage] = stage;
}

export async function xaiChat(messages, {
  maxTokens = 1500,
  temperature = 0.7,
  schema,
  schemaName = 'result',
  model = textModel(),
  reasoning = reasoningEffort(),
  request = requestJson
} = {}) {
  const response_format = schema
    ? { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } }
    : { type: 'json_object' };
  const data = await request('/chat/completions', {
    model,
    messages,
    max_tokens: maxTokens,
    temperature,
    reasoning_effort: reasoning,
    response_format
  });
  recordTokens(data, model);
  const content = data.choices?.[0]?.message?.content;
  if (content == null || content === '') {
    throw new XaiError('[xai] chat returned no content', { retryable: false });
  }
  return typeof content === 'string' ? content : JSON.stringify(content);
}

async function downloadAsset(url, fetchImpl, timeoutMs) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      last = error;
      await defaultSleep(500 * (attempt + 1));
    }
  }
  throw new XaiError(`[xai] download failed: ${last.message}`, { retryable: true });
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
  else if (item?.url) buffer = await downloadAsset(item.url, fetchImpl, 60_000);
  else throw new XaiError('[xai] image response had no image', { retryable: false });
  if (!buffer?.length) throw new XaiError('[xai] image response was empty', { retryable: false });
  usage.images += 1;
  usage.requests += 1;
  return buffer;
}

// Image-to-video: POST /v1/videos/generations, then GET /v1/videos/{request_id}
// until status is done, failed, or expired. The still is the first frame so
// the clip stays on the scene that was just drawn. Aspect ratio follows that
// still; the field is still sent for text-to-video.
export async function xaiVideo({
  prompt,
  imageBuffer,
  duration,
  aspectRatio = '16:9',
  resolution = videoResolution(),
  request = requestJson,
  get = getJson,
  fetchImpl = fetch,
  sleep = defaultSleep,
  now = Date.now,
  timeoutMs = Number(process.env.GROK_VIDEO_TIMEOUT_MS) || VIDEO_POLL_TIMEOUT_MS,
  intervalMs = VIDEO_POLL_INTERVAL_MS
} = {}) {
  const seconds = clipRequestSeconds(duration);
  const model = videoModel();
  const started = await request('/videos/generations', {
    model,
    prompt,
    duration: seconds,
    aspect_ratio: aspectRatio,
    resolution,
    generate_audio: false,
    ...(imageBuffer?.length
      ? { image: { url: `data:image/jpeg;base64,${imageBuffer.toString('base64')}` } }
      : {})
  });
  const id = started?.request_id;
  if (!id) throw new XaiError('[xai] video start returned no request_id', { retryable: false });

  const startedAt = now();
  for (;;) {
    if (now() - startedAt >= timeoutMs) {
      throw new XaiError(`[xai] video ${id} timed out after ${Math.round(timeoutMs / 1000)}s`, { retryable: false });
    }
    const poll = await get(`/videos/${id}`);
    const status = poll?.status;
    if (status == null || status === 'pending' || status === 'processing' || status === 'queued' || status === 'in_progress') {
      await sleep(intervalMs);
      continue;
    }
    if (status === 'done') {
      if (poll.video?.respect_moderation === false) {
        throw new XaiError(`[xai] video ${id} blocked by moderation`, { retryable: false });
      }
      const url = poll.video?.url;
      if (!url) throw new XaiError(`[xai] video ${id} completed without a url`, { retryable: false });
      const buffer = await downloadAsset(url, fetchImpl, 120_000);
      if (!buffer?.length) throw new XaiError(`[xai] video ${id} download was empty`, { retryable: false });
      const billed = Number(poll.video?.duration) || seconds;
      recordVideo(billed, { image: Boolean(imageBuffer?.length), model, resolution });
      return { buffer, duration: billed, requestedSeconds: seconds };
    }
    const message = poll.error?.message || status;
    throw new XaiError(`[xai] video ${id} ${status}: ${message}`, { retryable: false });
  }
}
