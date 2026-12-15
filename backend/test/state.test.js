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

  it('resets to empty history and warns when the file is corrupt', async () => {
    await withTempCwd('state-test-', async (dir) => {
      const originalWarn = console.warn;
      const warnings = [];
      console.warn = (...args) => warnings.push(args.join(' '));
      try {
        await mkdir(path.join(dir, 'data'), { recursive: true });
        await writeFile(path.join(dir, 'data', 'history-demo.json'), '{"usedTopics": [');
        assert.deepEqual(await loadHistory('demo'), { usedTopics: [], videos: [] });
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /resetting to empty history/);
      } finally {
        console.warn = originalWarn;
      }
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
