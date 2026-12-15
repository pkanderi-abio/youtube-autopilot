import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'fs/promises';
import path from 'path';
import { loadHistory, saveHistory } from '../src/lib/state.js';
import { withTempCwd } from './helpers/temp-cwd.js';

// NOTE: these tests swap process.cwd via withTempCwd; keep them sequential.
describe('channel history', () => {
  it('returns empty defaults when the history file is missing', async () => {
    await withTempCwd('state-test-', async () => {
      assert.deepEqual(await loadHistory('demo'), { usedTopics: [], videos: [] });
    });
  });

  it('stops on a corrupt file and leaves it untouched', async () => {
    await withTempCwd('state-test-', async (dir) => {
      const file = path.join(dir, 'data', 'history-demo.json');
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '{"usedTopics": [');
      await assert.rejects(loadHistory('demo'), /could not read history-demo\.json/);
      assert.equal(await readFile(file, 'utf8'), '{"usedTopics": [');
    });
  });

  it('trims usedTopics and videos to the last 200 entries on save', async () => {
    await withTempCwd('state-test-', async (dir) => {
      const history = {
        usedTopics: Array.from({ length: 250 }, (_, i) => `topic-${i}`),
        videos: Array.from({ length: 250 }, (_, i) => ({ title: `v-${i}` }))
      };
      await saveHistory('demo', history);
      const saved = JSON.parse(await readFile(path.join(dir, 'data', 'history-demo.json'), 'utf8'));
      assert.equal(saved.usedTopics.length, 200);
      assert.equal(saved.videos.length, 200);
      assert.equal(saved.usedTopics[0], 'topic-50');
      assert.equal(saved.videos[199].title, 'v-249');
    });
  });
});
