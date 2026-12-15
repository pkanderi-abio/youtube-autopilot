import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GROQ_MODEL,
  REASONING_HEADROOM,
  assertGroqConfigured,
  bodyRetrySeconds,
  callApi,
  classifyFailure,
  groqChat,
  groqMessages,
  retryDelayMs,
  usage
} from '../src/lib/groq.js';

const saved = process.env.GROQ_API_KEY;

describe('Groq client', { concurrency: 1 }, () => {
  beforeEach(() => { usage.requests = 0; usage.inputTokens = 0; usage.outputTokens = 0; usage.stages = {}; });
  afterEach(() => {
    if (saved === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = saved;
  });

  it('fails loud without a key', async () => {
    delete process.env.GROQ_API_KEY;
    assert.throws(assertGroqConfigured, /GROQ_API_KEY is not set/);
    await assert.rejects(callApi('/chat/completions', { body: {} }), /GROQ_API_KEY is not set/);
  });

  it('treats billing blocks as final and retries rate limits and bad JSON', () => {
    assert.deepEqual(classifyFailure(402, 'nope'), { retryable: false, credit: true });
    assert.deepEqual(classifyFailure(429, 'spending limit reached'), { retryable: false, credit: true });
    assert.deepEqual(classifyFailure(429, 'rate limit reached'), { retryable: true, credit: false });
    assert.deepEqual(classifyFailure(503, 'unavailable'), { retryable: true, credit: false });
    assert.deepEqual(classifyFailure(400, '{"error":{"code":"json_validate_failed"}}'), { retryable: true, credit: false });
    assert.deepEqual(classifyFailure(400, 'bad request'), { retryable: false, credit: false });
  });

  it('retries the per-minute 429 even though its body links to billing, and stops on the daily one', () => {
    const tpm = '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 6892, Requested 1579. Please try again in 3.532499999s. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing","type":"tokens","code":"rate_limit_exceeded"}}';
    assert.deepEqual(classifyFailure(429, tpm), { retryable: true, credit: false });
    assert.equal(bodyRetrySeconds(tpm), '5');
    assert.equal(bodyRetrySeconds('Please try again in 2m10.5s.'), '131');
    const tpd = 'Rate limit reached for model `openai/gpt-oss-120b` on tokens per day (TPD): Limit 200000. Please try again in 7m12s. https://console.groq.com/settings/billing';
    assert.deepEqual(classifyFailure(429, tpd), { retryable: false, credit: true });
  });

  it('honours Retry-After up to 65s and otherwise backs off', () => {
    assert.equal(retryDelayMs(0, '40'), 40_000);
    assert.equal(retryDelayMs(0, '300'), 65_000);
    assert.equal(retryDelayMs(0), 1000);
    assert.equal(retryDelayMs(8), 16000);
  });

  it('puts the schema in the system prompt', () => {
    const out = groqMessages([{ role: 'system', content: 'Reply in JSON.' }, { role: 'user', content: 'hi' }], { type: 'object' });
    assert.equal(out.length, 2);
    assert.match(out[0].content, /^Reply in JSON\.[\s\S]*\{"type":"object"\}$/);
    assert.equal(groqMessages([{ role: 'user', content: 'hi' }], { type: 'object' })[0].role, 'system');
  });

  it('sends JSON mode with reasoning headroom and counts tokens', async () => {
    let sent;
    const text = await groqChat([{ role: 'user', content: 'x' }], {
      maxTokens: 400,
      schema: { type: 'object' },
      request: async (path, body) => {
        sent = { path, body };
        return { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 100, completion_tokens: 50 } };
      }
    });
    assert.equal(text, '{"ok":true}');
    assert.equal(sent.path, '/chat/completions');
    assert.equal(sent.body.model, DEFAULT_GROQ_MODEL);
    assert.equal(sent.body.max_tokens, 400 + REASONING_HEADROOM);
    assert.equal(sent.body.reasoning_effort, 'low');
    assert.deepEqual(sent.body.response_format, { type: 'json_object' });
    assert.deepEqual([usage.requests, usage.inputTokens, usage.outputTokens], [1, 100, 50]);
  });

  it('rejects an empty reply', async () => {
    await assert.rejects(groqChat([{ role: 'user', content: 'x' }], { request: async () => ({ choices: [{ message: { content: '' } }] }) }), /no content/);
  });

  it('waits out a 429 Retry-After, then succeeds; stops at once on a billing block', async () => {
    process.env.GROQ_API_KEY = 'k';
    const calls = [];
    const waits = [];
    const responses = [
      { ok: false, status: 429, headers: { get: () => '40' }, text: async () => 'rate limit reached' },
      { ok: true, json: async () => ({ fine: true }) }
    ];
    const out = await callApi('/chat/completions', {
      body: {},
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async (url, init) => { calls.push([url, init.headers.Authorization]); return responses.shift(); }
    });
    assert.deepEqual(out, { fine: true });
    assert.deepEqual(calls[0], ['https://api.groq.com/openai/v1/chat/completions', 'Bearer k']);
    assert.deepEqual(waits, [40_000]);

    let tries = 0;
    await assert.rejects(callApi('/chat/completions', {
      body: {},
      sleep: async () => {},
      fetchImpl: async () => { tries += 1; return { ok: false, status: 402, text: async () => 'payment required' }; }
    }), (error) => error.credit === true && /not retried/.test(error.message));
    assert.equal(tries, 1);
  });
});
