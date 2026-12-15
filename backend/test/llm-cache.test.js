import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { cached, closeCache, openCache, MAX_AGE_MS } from '../src/lib/llmCache.js';

const quota = Object.assign(new Error('per day'), { name: 'LlmError' });
let file;
let asked;
const ask = (prompt, stage = 'script') => cached({ prompt }, stage, async () => {
  asked.push(prompt);
  return { text: `${prompt} #${asked.length}` };
});

describe('dry-run resume', () => {
  beforeEach(() => {
    file = path.join(mkdtempSync(path.join(tmpdir(), 'resume-')), 'out', 'resume-long.json');
    asked = [];
  });

  it('replays answers after a quota failure and asks only what is new', async () => {
    openCache(file);
    const first = await ask('a');
    await ask('b');
    assert.equal(closeCache({ error: quota, stage: 'script' }).kept, 2);
    assert.equal(openCache(file), 2);
    assert.deepEqual(await ask('a'), first);
    await ask('b');
    await ask('c');
    assert.deepEqual(asked, ['a', 'b', 'c']);
    assert.equal(closeCache().hits, 2);
    assert.equal(existsSync(file), false);
  });

  it('keeps answers on disk when the process is killed', async () => {
    openCache(file);
    await ask('a');
    assert.equal(openCache(file), 1);
    closeCache();
  });

  it('gives a repeated prompt its own answer each time', async () => {
    openCache(file);
    const one = await ask('same');
    const two = await ask('same');
    assert.notDeepEqual(one, two);
    closeCache({ error: quota });
    openCache(file);
    assert.deepEqual([await ask('same'), await ask('same')], [one, two]);
    assert.equal(asked.length, 2);
    closeCache();
  });

  it('asks again for the stage that rejected its answers', async () => {
    openCache(file);
    await ask('a', 'script');
    await ask('f', 'fact');
    assert.equal(closeCache({ error: new Error('[fact] failed'), stage: 'fact' }).kept, 1);
    openCache(file);
    await ask('a', 'script');
    await ask('f', 'fact');
    assert.deepEqual(asked, ['a', 'f', 'f']);
    closeCache();
  });

  it('is not changed by callers editing an answer', async () => {
    openCache(file);
    (await ask('a')).text = 'edited';
    closeCache({ error: quota });
    openCache(file);
    assert.equal((await ask('a')).text, 'a #1');
    closeCache();
  });

  it('drops old, unreadable, and --fresh caches, and does nothing when not opened', async () => {
    openCache(file);
    await ask('a');
    closeCache({ error: quota });
    assert.equal(openCache(file, { now: Date.now() + MAX_AGE_MS + 1000 }), 0);
    assert.equal(openCache(file, { fresh: true }), 0);
    await ask('a');
    writeFileSync(file, '{broken');
    assert.equal(openCache(file), 0);
    closeCache();
    await ask('a');
    await ask('a');
    assert.equal(existsSync(file), false);
    assert.equal(asked.length, 4);
  });
});
