import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ATTEMPTS,
  PRICE,
  XaiError,
  assertXaiConfigured,
  classifyXaiFailure,
  estimatedCostUsd,
  requestJson,
  retryDelayMs,
  usage,
  xaiChat,
  xaiImage,
  xaiVideo
} from '../src/lib/xai.js';

const saved = {
  key: process.env.XAI_API_KEY,
  usage: { ...usage }
};

function restoreUsage() {
  usage.inputTokens = 0;
  usage.outputTokens = 0;
  usage.images = 0;
  usage.requests = 0;
  usage.videoSeconds = 0;
  usage.videoImages = 0;
  usage.videoUsd = 0;
}

describe('xAI client', { concurrency: 1 }, () => {
  beforeEach(() => {
    process.env.XAI_API_KEY = 'test-key';
    restoreUsage();
  });
  afterEach(() => {
    if (saved.key === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = saved.key;
    restoreUsage();
  });

  it('treats 402 and credit messages as final', () => {
    assert.deepEqual(classifyXaiFailure(402, 'nope'), { retryable: false, credit: true });
    assert.deepEqual(classifyXaiFailure(429, 'insufficient credits'), { retryable: false, credit: true });
    assert.deepEqual(classifyXaiFailure(400, 'payment required'), { retryable: false, credit: true });
    assert.deepEqual(classifyXaiFailure(429, 'rate limit'), { retryable: true, credit: false });
    assert.deepEqual(classifyXaiFailure(503, 'unavailable'), { retryable: true, credit: false });
    assert.deepEqual(classifyXaiFailure(400, 'bad prompt'), { retryable: false, credit: false });
  });

  it('honours Retry-After and otherwise backs off', () => {
    assert.equal(retryDelayMs(0, '2'), 2000);
    assert.equal(retryDelayMs(0), 1000);
    assert.equal(retryDelayMs(3), 8000);
    assert.equal(retryDelayMs(8), 16000);
  });

  it('refuses to call xAI without a key', async () => {
    delete process.env.XAI_API_KEY;
    let called = 0;
    await assert.rejects(
      () => requestJson('/chat/completions', {}, { fetchImpl: () => { called += 1; }, sleep: async () => {} }),
      /XAI_API_KEY/
    );
    assert.equal(called, 0);
    assert.throws(() => assertXaiConfigured(), /console\.x\.ai/);
  });

  it('retries 429 and 5xx, then returns the body', async () => {
    const seen = [];
    const fetchImpl = async (_url, init) => {
      seen.push(JSON.parse(init.body).model);
      if (seen.length < 3) {
        return { ok: false, status: seen.length === 1 ? 429 : 502, headers: { get: () => '0' }, text: async () => 'busy' };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };
    const body = await requestJson('/chat/completions', { model: 'grok-4.7' }, { fetchImpl, sleep: async () => {} });
    assert.deepEqual(body, { ok: true });
    assert.equal(seen.length, 3);
  });

  it('does not retry insufficient credit', async () => {
    let called = 0;
    const fetchImpl = async () => {
      called += 1;
      return { ok: false, status: 402, headers: { get: () => null }, text: async () => '{"error":"insufficient credits"}' };
    };
    await assert.rejects(
      () => requestJson('/images/generations', { prompt: 'x' }, { fetchImpl, sleep: async () => {} }),
      (error) => {
        assert.ok(error instanceof XaiError);
        assert.equal(error.credit, true);
        assert.equal(error.retryable, false);
        assert.match(error.message, /not retried/);
        return true;
      }
    );
    assert.equal(called, 1);
  });

  it('stops after the bounded attempt budget', async () => {
    let called = 0;
    const fetchImpl = async () => {
      called += 1;
      return { ok: false, status: 503, headers: { get: () => '0' }, text: async () => 'down' };
    };
    await assert.rejects(
      () => requestJson('/chat/completions', {}, { fetchImpl, sleep: async () => {} }),
      /503/
    );
    assert.equal(called, MAX_ATTEMPTS);
  });

  it('sends structured output and records tokens', async () => {
    let payload;
    const request = async (path, body) => {
      payload = { path, body };
      return { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 20, completion_tokens: 5 } };
    };
    const text = await xaiChat(
      [{ role: 'user', content: 'hi' }],
      { schema: { type: 'object' }, schemaName: 'edit_plan', request }
    );
    assert.equal(text, '{"ok":true}');
    assert.equal(payload.path, '/chat/completions');
    assert.equal(payload.body.response_format.type, 'json_schema');
    assert.equal(payload.body.response_format.json_schema.name, 'edit_plan');
    assert.equal(payload.body.reasoning_effort, 'low');
    assert.equal(usage.inputTokens, 20);
    assert.equal(usage.outputTokens, 5);
    assert.equal(estimatedCostUsd(), 20 / 1e6 * PRICE.inputPerMillion + 5 / 1e6 * PRICE.outputPerMillion);
  });

  it('decodes a base64 image and a url image without a second generation', async () => {
    const request = async () => ({ data: [{ b64_json: Buffer.from('still').toString('base64') }] });
    const buf = await xaiImage('a lighthouse', { request, fetchImpl: () => { throw new Error('no download'); } });
    assert.equal(buf.toString(), 'still');

    const requestUrl = async (path, body) => {
      assert.equal(path, '/images/generations');
      assert.equal(body.response_format, 'b64_json');
      assert.equal(body.aspect_ratio, '9:16');
      assert.equal(body.resolution, '1k');
      return { data: [{ url: 'https://imgen.x.ai/example.jpg' }] };
    };
    const fetched = [];
    const fromUrl = await xaiImage('vertical', {
      aspectRatio: '9:16',
      request: requestUrl,
      fetchImpl: async (url) => {
        fetched.push(url);
        return { ok: true, arrayBuffer: async () => Uint8Array.from([9, 9, 9]).buffer };
      }
    });
    assert.deepEqual([...fromUrl], [9, 9, 9]);
    assert.deepEqual(fetched, ['https://imgen.x.ai/example.jpg']);
    assert.equal(usage.images, 2);
  });

  it('starts an image-to-video job, polls, and bills the returned seconds', async () => {
    delete process.env.GROK_VIDEO_MODEL;
    delete process.env.GROK_VIDEO_RESOLUTION;
    let t = 0;
    const request = async (path, body) => {
      assert.equal(path, '/videos/generations');
      assert.equal(body.model, 'grok-imagine-video-1.5-lite');
      assert.equal(body.duration, 8);
      assert.equal(body.aspect_ratio, '9:16');
      assert.equal(body.resolution, '720p');
      assert.equal(body.generate_audio, false);
      assert.match(body.image.url, /^data:image\/jpeg;base64,/);
      return { request_id: 'req-1' };
    };
    let polls = 0;
    const get = async (path) => {
      assert.equal(path, '/videos/req-1');
      polls += 1;
      if (polls === 1) return { status: 'pending' };
      return { status: 'done', video: { url: 'https://vidgen.x.ai/a.mp4', duration: 8, respect_moderation: true } };
    };
    const clip = await xaiVideo({
      prompt: 'the boat moves',
      imageBuffer: Buffer.from('still'),
      duration: 7.6,
      aspectRatio: '9:16',
      request,
      get,
      fetchImpl: async (url) => {
        assert.equal(url, 'https://vidgen.x.ai/a.mp4');
        return { ok: true, arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer };
      },
      sleep: async () => { t += 5000; },
      now: () => t,
      timeoutMs: 60_000
    });
    assert.equal(polls, 2);
    assert.equal(clip.duration, 8);
    assert.equal(clip.requestedSeconds, 8);
    assert.deepEqual([...clip.buffer], [1, 2, 3, 4]);
    assert.equal(usage.videoSeconds, 8);
    assert.equal(usage.videoImages, 1);
    assert.equal(usage.videoUsd, 8 * 0.03 + 0.01);
  });

  it('does not poll when video start is out of credit', async () => {
    let polls = 0;
    await assert.rejects(
      () => xaiVideo({
        prompt: 'x',
        imageBuffer: Buffer.from('still'),
        duration: 4,
        request: async () => { throw new XaiError('402 insufficient credits', { status: 402, credit: true }); },
        get: async () => { polls += 1; return { status: 'done' }; },
        sleep: async () => {}
      }),
      (error) => error.credit === true
    );
    assert.equal(polls, 0);
    assert.equal(usage.videoSeconds, 0);
  });

  it('treats moderation and timeout as a failed clip, not a billing error', async () => {
    await assert.rejects(
      () => xaiVideo({
        prompt: 'x',
        imageBuffer: Buffer.from('still'),
        duration: 4,
        request: async () => ({ request_id: 'req-m' }),
        get: async () => ({ status: 'failed', error: { code: 'invalid_argument', message: 'content blocked by moderation' } }),
        sleep: async () => {},
        now: () => 0,
        timeoutMs: 60_000
      }),
      (error) => {
        assert.equal(error.credit, false);
        assert.match(error.message, /moderation/);
        return true;
      }
    );
    await assert.rejects(
      () => xaiVideo({
        prompt: 'x',
        duration: 4,
        request: async () => ({ request_id: 'req-t' }),
        get: async () => { throw new Error('should not poll'); },
        sleep: async () => {},
        now: () => 0,
        timeoutMs: 0
      }),
      /timed out/
    );
    assert.equal(usage.videoUsd, 0);
  });
});
