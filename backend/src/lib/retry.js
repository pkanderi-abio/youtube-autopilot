// Bounded retries for flaky network calls. Credit and auth failures are not
// retried: another attempt would fail the same way.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MAX_RETRY_DELAY_MS = 16_000;
const MAX_RETRY_AFTER_MS = 65_000;

// Shared backoff: honour Retry-After (seconds or HTTP date) when present,
// otherwise capped exponential backoff.
export function resolveRetryDelayMs(attempt, retryAfterHeader) {
  if (retryAfterHeader) {
    const seconds = Number(retryAfterHeader);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
    const when = Date.parse(retryAfterHeader);
    if (Number.isFinite(when)) return Math.min(Math.max(0, when - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return Math.min(MAX_RETRY_DELAY_MS, 1000 * 2 ** attempt);
}

// How long the body of a 429 asks us to wait, in whole seconds: Google sends
// "retryDelay": "34s" and "Please retry in 34.07s".
export function bodyRetrySeconds(text) {
  const m = String(text || '').match(/(?:"retryDelay":\s*"|retry in )([\d.]+)s/i);
  return m ? String(Math.ceil(Number(m[1]) + 0.5)) : null;
}

const TRANSIENT_NETWORK_CODES = new Set([
  'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH'
]);

// Node's fetch throws TypeError for both transient network failures and
// permanent config errors (e.g. an invalid URL), so look at the cause code
// first and only treat a cause-less TypeError as retryable.
export function isTransientFetchError(error) {
  if (!error) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  const code = error.cause?.code;
  if (code) return TRANSIENT_NETWORK_CODES.has(code);
  if (error.name === 'TypeError') return /fetch failed|network/i.test(String(error.message || ''));
  return false;
}

export function isTransientError(error) {
  if (!error) return false;
  if (error.credit) return false;
  if (error.retryable === false) return false;
  const message = String(error.message || error);
  // Transient network signals win over status-code text (e.g. a proxy echoing
  // 403 while the socket reset), then auth/credit errors are final.
  if (/429|rate|timeout|ECONN|socket|fetch/i.test(message)) return true;
  if (/insufficient credit|invalid_grant|unauthorized|forbidden|quotaExceeded|dailyLimitExceeded/i.test(message)) return false;
  if (/\b(401|403|400|402)\b/.test(message)) return false;
  return true;
}

export async function withRetry(fn, { attempts = 4, label = 'request', sleepFn = sleep } = {}) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      last = error;
      if (!isTransientError(error) || attempt === attempts - 1) throw error;
      const delay = resolveRetryDelayMs(attempt);
      console.warn(`[retry] ${label} (${error.message}) - attempt ${attempt + 2}/${attempts} in ${delay}ms`);
      await sleepFn(delay);
    }
  }
  throw last;
}

/** Run `fn(item, index)` across `items` with at most `concurrency` in flight, preserving order. */
export async function mapLimit(items, concurrency, fn) {
  const list = Array.from(items);
  if (!list.length) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  const results = new Array(list.length);
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const index = cursor++;
      results[index] = await fn(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}
