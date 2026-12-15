import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  bodyRetrySeconds,
  isTransientError,
  isTransientFetchError,
  mapLimit,
  resolveRetryDelayMs,
  withRetry
} from '../src/lib/retry.js';

describe('retry helpers', () => {
  describe('isTransientError', () => {
    it('does not retry credit, auth, or 4xx errors', () => {
      assert.equal(isTransientError({ credit: true, message: '402 payment required' }), false);
      assert.equal(isTransientError({ retryable: false, message: 'whatever' }), false);
      assert.equal(isTransientError(new Error('401 unauthorized')), false);
      assert.equal(isTransientError(new Error('403 forbidden')), false);
      assert.equal(isTransientError(new Error('400 bad request')), false);
      assert.equal(isTransientError(new Error('402 payment required')), false);
      assert.equal(isTransientError(new Error('dailyLimitExceeded')), false);
    });

    it('retries rate limits, timeouts, and network failures', () => {
      assert.equal(isTransientError(new Error('429 rate limit reached')), true);
      assert.equal(isTransientError(new Error('ETIMEDOUT socket timeout')), true);
      assert.equal(isTransientError(new Error('ECONNRESET')), true);
      assert.equal(isTransientError(new Error('fetch failed')), true);
      assert.equal(isTransientError(null), false);
    });

    it('treats network errors that mention a 4xx code as transient', () => {
      assert.equal(isTransientError(new Error('fetch failed: HTTP 403 from proxy')), true);
      assert.equal(isTransientError(new Error('socket hang up (401 reflected)')), true);
      assert.equal(isTransientError(new Error('ECONNREFUSED: 400 upstream')), true);
    });
  });

  describe('isTransientFetchError', () => {
    const fetchError = (code) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
    const namedError = (name, message = name) => Object.assign(new Error(message), { name });

    it('classifies DNS and connection failures by cause code', () => {
      assert.equal(isTransientFetchError(fetchError('ENOTFOUND')), true);
      assert.equal(isTransientFetchError(fetchError('ECONNREFUSED')), true);
      assert.equal(isTransientFetchError(fetchError('ETIMEDOUT')), true);
    });

    it('does not retry an invalid-URL TypeError', () => {
      assert.equal(isTransientFetchError(new TypeError('Invalid URL')), false);
      assert.equal(isTransientFetchError(Object.assign(new TypeError('invalid'), { cause: { code: 'ERR_INVALID_URL' } })), false);
    });

    it('retries timeouts and aborts', () => {
      assert.equal(isTransientFetchError(namedError('TimeoutError', 'slow')), true);
      assert.equal(isTransientFetchError(namedError('AbortError', 'stop')), true);
    });
  });

  describe('resolveRetryDelayMs', () => {
    it('caps Retry-After and exponential backoff', () => {
      assert.equal(resolveRetryDelayMs(0, '40'), 40_000);
      assert.equal(resolveRetryDelayMs(0, '300'), 65_000);
      assert.equal(resolveRetryDelayMs(0), 1000);
      assert.equal(resolveRetryDelayMs(4), 16_000);
    });

    it('parses the retry hints in a Gemini error body', () => {
      assert.equal(bodyRetrySeconds('{"retryDelay": "34s"}'), '35');
      assert.equal(bodyRetrySeconds('Please retry in 34.07s.'), '35');
    });

    it('honours an HTTP-date Retry-After header and clamps it', () => {
      const future = new Date(Date.now() + 10_000).toUTCString();
      const delay = resolveRetryDelayMs(0, future);
      assert.ok(delay > 0 && delay <= 65_000);
      const far = new Date(Date.now() + 10 * 60_000).toUTCString();
      assert.equal(resolveRetryDelayMs(0, far), 65_000);
    });

    it('falls back to exponential backoff for a non-numeric header', () => {
      assert.equal(resolveRetryDelayMs(0, 'not-a-date'), 1000);
      assert.equal(resolveRetryDelayMs(1, 'garbage'), 2000);
    });

    it('returns null when the body has no retry hint', () => {
      assert.equal(bodyRetrySeconds('no hint here'), null);
      assert.equal(bodyRetrySeconds(''), null);
      assert.equal(bodyRetrySeconds(undefined), null);
    });
  });

  describe('withRetry', () => {
    it('retries transient failures and succeeds', async () => {
      let calls = 0;
      const waits = [];
      const result = await withRetry(async () => {
        calls += 1;
        if (calls < 3) throw new Error('ECONNRESET');
        return 'ok';
      }, { attempts: 4, sleepFn: async (ms) => { waits.push(ms); } });
      assert.equal(result, 'ok');
      assert.equal(calls, 3);
      assert.deepEqual(waits, [1000, 2000]);
    });

    it('uses the default attempt count and backoff when options are omitted', async () => {
      let calls = 0;
      const waits = [];
      const originalWarn = console.warn;
      console.warn = () => {};
      try {
        await assert.rejects(withRetry(async () => {
          calls += 1;
          throw new Error('503 unavailable');
        }, { sleepFn: async (ms) => { waits.push(ms); } }), /503 unavailable/);
      } finally {
        console.warn = originalWarn;
      }
      assert.equal(calls, 4);
      assert.deepEqual(waits, [1000, 2000, 4000]);
    });

    it('stops at the attempt cap and rethrows the last error', async () => {
      let calls = 0;
      await assert.rejects(withRetry(async () => {
        calls += 1;
        throw new Error('503 unavailable');
      }, { attempts: 3, sleepFn: async () => { } }), /503 unavailable/);
      assert.equal(calls, 3);
    });

    it('does not retry non-transient errors', async () => {
      let calls = 0;
      await assert.rejects(withRetry(async () => {
        calls += 1;
        throw new Error('403 forbidden');
      }, { attempts: 4, sleepFn: async () => { } }), /403 forbidden/);
      assert.equal(calls, 1);
    });
  });

  describe('mapLimit', () => {
    it('caps in-flight concurrency and preserves input order', async () => {
      let active = 0;
      let peak = 0;
      const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n, idx) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, n * 5));
        active -= 1;
        return `${idx}:${n * 10}`;
      });
      assert.equal(peak, 2);
      assert.deepEqual(out, ['0:50', '1:10', '2:40', '3:20', '4:30']);
    });
  });
});
