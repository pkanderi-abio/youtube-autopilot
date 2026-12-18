import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  FREE_MODELS,
  THINKING_HEADROOM,
  assertGeminiConfigured,
  callApi,
  classifyFailure,
  geminiChat,
  geminiMessages,
  geminiModels,
  spentModels,
  usage
} from '../src/lib/gemini.js';
import { completeJSON } from '../src/lib/llm.js';

const saved = process.env.GEMINI_API_KEY;
delete process.env.GEMINI_MODEL;
const MINUTE = { retryable: true, credit: false };
const FINAL = { retryable: false, credit: true };

// A RESOURCE_EXHAUSTED 429. The message is the same for both windows; only
// the quotaId tells them apart.
const exhausted = (window, delay) => JSON.stringify([{
  error: {
    code: 429,
    message: 'You exceeded your current quota, please check your plan and billing details.',
    status: 'RESOURCE_EXHAUSTED',
    details: [
      { violations: [{ quotaId: `GenerateRequestsPer${window}PerProjectPerModel-FreeTier` }] },
      { retryDelay: delay }
    ]
  }
}]);

const refuse = (status, body, header = null) => ({
  ok: false, status, headers: { get: () => header }, text: async () => body
});

describe('Gemini client', { concurrency: 1 }, () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'k';
    Object.assign(usage, { requests: 0, inputTokens: 0, outputTokens: 0, stages: {}, models: new Set() });
    spentModels.clear();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = saved;
  });

  it('fails loud without a key', async () => {
    delete process.env.GEMINI_API_KEY;
    assert.throws(assertGeminiConfigured, /GEMINI_API_KEY is not set/);
    await assert.rejects(callApi('/chat/completions', { body: {} }), /GEMINI_API_KEY is not set/);
  });

  it('retries the per-minute limit and stops on the daily one', () => {
    assert.deepEqual(classifyFailure(429, exhausted('Minute', '34s')), MINUTE);
    assert.deepEqual(classifyFailure(429, exhausted('Day', '34s')), FINAL);
    assert.deepEqual(classifyFailure(429, '{"error":{"code":"rate_limit_exceeded"}}'), MINUTE);
    assert.deepEqual(classifyFailure(429, '{"error":{"code":"quota_exceeded"}}'), FINAL);
    assert.deepEqual(classifyFailure(429, ''), MINUTE);
  });

  it('retries server errors, and not billing, bad keys, or bad requests', () => {
    assert.deepEqual(classifyFailure(503, 'UNAVAILABLE'), MINUTE);
    assert.deepEqual(classifyFailure(402, 'payment_required'), FINAL);
    for (const status of [400, 401, 403, 404]) {
      assert.deepEqual(classifyFailure(status, 'no'), { retryable: false, credit: false });
    }
  });

  it('puts the schema in the system prompt', () => {
    const out = geminiMessages([{ role: 'system', content: 'Reply in JSON.' }, { role: 'user', content: 'hi' }], { type: 'object' });
    assert.equal(out.length, 2);
    assert.match(out[0].content, /^Reply in JSON\.[\s\S]*\{"type":"object"\}$/);
    assert.equal(geminiMessages([{ role: 'user', content: 'hi' }], { type: 'object' })[0].role, 'system');
  });

  it('sends JSON mode with room to think and counts tokens', async () => {
    let sent;
    const text = await geminiChat([{ role: 'user', content: 'x' }], {
      maxTokens: 400,
      request: async (path, body) => {
        sent = { path, body };
        return { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 100, completion_tokens: 50 } };
      }
    });
    assert.equal(text, '{"ok":true}');
    assert.equal(sent.path, '/chat/completions');
    assert.deepEqual(sent.body, {
      model: FREE_MODELS[0],
      messages: [{ role: 'user', content: 'x' }],
      max_tokens: 400 + THINKING_HEADROOM,
      reasoning_effort: 'low',
      response_format: { type: 'json_object' }
    });
    assert.deepEqual([usage.requests, usage.inputTokens, usage.outputTokens], [1, 100, 50]);
  });

  it('rejects an empty reply and says why', async () => {
    const request = async () => ({ choices: [{ finish_reason: 'content_filter', message: {} }] });
    await assert.rejects(geminiChat([{ role: 'user', content: 'x' }], { request }), /no content \(finish reason: content_filter\)/);
  });

  it('waits the time Google asks for, from the header or the body', async () => {
    const calls = [];
    const waits = [];
    const responses = [
      refuse(429, exhausted('Minute', '34s')),
      refuse(429, 'slow down', '40'),
      { ok: true, json: async () => ({ fine: true }) }
    ];
    const out = await callApi('/chat/completions', {
      body: {},
      sleep: async (ms) => { waits.push(ms); },
      fetchImpl: async (url, init) => { calls.push([url, init.headers.Authorization]); return responses.shift(); }
    });
    assert.deepEqual(out, { fine: true });
    assert.deepEqual(calls[0], ['https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', 'Bearer k']);
    assert.deepEqual(waits, [35_000, 40_000]);
  });

  it('asks once on the daily limit, and gives up on an outage after 4 tries', async () => {
    let tries = 0;
    const answer = (res) => ({ body: {}, sleep: async () => {}, fetchImpl: async () => { tries += 1; return res; } });
    await assert.rejects(callApi('/x', answer(refuse(429, exhausted('Day', '34s')))), (error) => error.credit && /not retried/.test(error.message));
    assert.equal(tries, 1);
    tries = 0;
    await assert.rejects(callApi('/x', answer(refuse(503, 'down'))), (error) => !error.credit && error.status === 503);
    assert.equal(tries, 4);
  });

  describe('switching models', () => {
    const fail = (status, flags) => Object.assign(new Error(String(status)), { name: 'LlmError', status, retryable: false, credit: false, ...flags });
    const ask = (errors) => {
      const tried = [];
      const request = async (path, { model }) => {
        tried.push(model);
        if (errors[model]) throw errors[model];
        return { choices: [{ message: { content: '{}' } }] };
      };
      return { tried, go: () => geminiChat([{ role: 'user', content: 'x' }], { request }) };
    };
    const [first, second, third] = FREE_MODELS;

    it('moves on when a model is out of requests, and does not go back to it', async () => {
      const { tried, go } = ask({ [first]: fail(429, { credit: true }), [second]: fail(404) });
      await go();
      await go();
      assert.deepEqual(tried, [first, second, third, third]);
      assert.deepEqual([...usage.models], [third]);
    });

    it('tries an overloaded model again on the next request', async () => {
      const { tried, go } = ask({ [first]: fail(503, { retryable: true }) });
      await go();
      await go();
      assert.deepEqual(tried, [first, second, first, second]);
    });

    it('stops at once on a bad key or a billing block', async () => {
      for (const error of [fail(400), fail(402, { credit: true })]) {
        const { tried, go } = ask({ [first]: error });
        await assert.rejects(go(), (thrown) => thrown === error);
        assert.deepEqual(tried, [first]);
      }
    });

    it('fails with a daily-limit error when every model is used up', async () => {
      const { tried, go } = ask(Object.fromEntries(FREE_MODELS.map((model) => [model, fail(429, { credit: true })])));
      await assert.rejects(go(), (error) => error.credit);
      await assert.rejects(go(), (error) => error.credit && /every free model/.test(error.message));
      assert.equal(tried.length, FREE_MODELS.length);
    });

    it('puts GEMINI_MODEL first and keeps the others behind it', () => {
      process.env.GEMINI_MODEL = third;
      assert.deepEqual(geminiModels().slice(0, 2), [third, first]);
      assert.equal(geminiModels().length, FREE_MODELS.length);
      delete process.env.GEMINI_MODEL;
    });
  });

  describe('completeJSON', () => {
    it('retries once on malformed JSON, escalating away from the failing model, and preserves raw text if retry fails', async () => {
      const tried = [];
      const recovered = await completeJSON('hi', {
        chat: (messages, opts) => geminiChat(messages, {
          ...opts,
          request: async (path, { model }) => {
            tried.push(model);
            return { choices: [{ message: { content: tried.length === 1 ? '{"scenes": [Invalid' : '{"scenes": []}' } }] };
          }
        })
      });
      assert.deepEqual(recovered, { scenes: [] });
      assert.deepEqual(tried, [FREE_MODELS[0], FREE_MODELS[1]]);

      let calls = 0;
      await assert.rejects(
        completeJSON('hi', { chat: async () => (++calls === 1 ? '{bad1' : '{bad2') }),
        (err) => err instanceof SyntaxError && err.raw === '{bad2'
      );
      assert.equal(calls, 2);
    });
  });
});
