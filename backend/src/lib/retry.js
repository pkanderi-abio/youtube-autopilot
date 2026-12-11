// Bounded retries for flaky network calls. Credit and auth failures are not
// retried: another attempt would fail the same way.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isTransientError(error) {
  if (!error) return false;
  if (error.credit) return false;
  if (error.retryable === false) return false;
  const message = String(error.message || error);
  if (/insufficient credit|invalid_grant|unauthorized|forbidden|quotaExceeded|dailyLimitExceeded/i.test(message)) return false;
  if (/\b(401|403|400|402)\b/.test(message) && !/429|rate|timeout|ECONN|socket|fetch/i.test(message)) return false;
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
      const delay = Math.min(16_000, 1000 * 2 ** attempt);
      console.warn(`[retry] ${label} (${error.message}) - attempt ${attempt + 2}/${attempts} in ${delay}ms`);
      await sleepFn(delay);
    }
  }
  throw last;
}
