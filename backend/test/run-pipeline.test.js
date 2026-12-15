import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { loadChannel, plannedSeconds, buildGateInputs } from '../src/run-pipeline.js';
import { findChannelJob, nextCronRuns } from '../../frontend/build-data.js';
import { withTempCwd } from './helpers/temp-cwd.js';

function script(scenes, extra = {}) {
  return { scenes, ...extra };
}

// loadChannel reads config/channels.json relative to process.cwd(); point it
// at a temporary channels file by swapping cwd for the duration of the test.
// NOTE: process.chdir is process-global - keep these tests sequential.
function withChannelsFile(channels, fn) {
  return withTempCwd('pipeline-test-', async (dir) => {
    const configDir = path.join(dir, 'config');
    await mkdir(configDir, { recursive: true });
    await writeFile(path.join(configDir, 'channels.json'), JSON.stringify({ channels }));
    return fn();
  });
}

describe('pipeline helpers', () => {
  describe('loadChannel', () => {
    const channels = [
      {
        id: 'demo',
        format: 'short',
        formats: {
          long: { voiceRate: '-8%' },
          short: { publish: false }
        }
      }
    ];

    it('rejects an invalid format override', async () => {
      await withChannelsFile(channels, async () => {
        await assert.rejects(() => loadChannel('demo', 'medium'), /Invalid format/);
      });
    });

    it('rejects an unknown channel id', async () => {
      await withChannelsFile(channels, async () => {
        await assert.rejects(() => loadChannel('nope'), /Unknown channel id/);
      });
    });

    it('rejects a channel whose base format is invalid', async () => {
      await withChannelsFile([{ id: 'bad', format: 'medium' }], async () => {
        await assert.rejects(() => loadChannel('bad'), /Invalid format/);
      });
    });

    it('merges per-format overrides over the base channel', async () => {
      await withChannelsFile(channels, async () => {
        const long = await loadChannel('demo', 'long');
        assert.equal(long.format, 'long');
        assert.equal(long.voiceRate, '-8%');
        const short = await loadChannel('demo');
        assert.equal(short.format, 'short');
        assert.equal(short.publish, false);
        assert.equal(short.voiceRate, undefined);
      });
    });
  });

  describe('plannedSeconds', () => {
    it('returns the voice duration for a sung script', () => {
      const s = script([{ duration: 6 }, { duration: 6 }], { sung: true });
      assert.equal(plannedSeconds(s, { scenes: [] }, { duration: 12.5 }), 12.5);
    });

    it('returns 0 for an empty plan', () => {
      const s = script([{ speechDuration: 3 }]);
      assert.equal(plannedSeconds(s, { scenes: [] }, { duration: 99 }), 0);
    });

    it('sums speech duration plus pause for each kept scene', () => {
      const s = script([
        { speechDuration: 3.5 },
        { speechDuration: 4.0 },
        { speechDuration: 9.9 }
      ]);
      const plan = {
        scenes: [
          { index: 0, pauseSeconds: 0.3 },
          { index: 1, pauseSeconds: 1.2 }
        ]
      };
      assert.equal(plannedSeconds(s, plan, { duration: 99 }), 9.0);
    });

    it('sums every scene when all indices are kept', () => {
      const s = script([
        { speechDuration: 1.0 },
        { speechDuration: 2.0 },
        { speechDuration: 3.0 }
      ]);
      const plan = {
        scenes: [
          { index: 0, pauseSeconds: 0.1 },
          { index: 1, pauseSeconds: 0.2 },
          { index: 2, pauseSeconds: 0.3 }
        ]
      };
      assert.ok(Math.abs(plannedSeconds(s, plan, { duration: 0 }) - 6.6) < 1e-9);
    });
  });

  describe('buildGateInputs', () => {
    it('maps kept scenes in plan order and passes runtime and probes through', async () => {
      const scenes = [
        { imagery: 'real', relevant: true, id: 0 },
        { imagery: 'real', relevant: true, id: 1 },
        { imagery: 'card', relevant: false, id: 2 }
      ];
      const plan = { scenes: [{ index: 2 }, { index: 0 }] };
      const probed = [];
      const inputs = await buildGateInputs(script(scenes), plan, 42.5, '/tmp/fake.mp4', {
        probeDurationFn: async (file) => { probed.push(['duration', file]); return 41.0; },
        probeMaxVolumeDbFn: async (file) => { probed.push(['volume', file]); return -3.2; }
      });
      assert.deepEqual(inputs.scenes.map((x) => x.id), [2, 0]);
      assert.equal(inputs.audioSeconds, 42.5);
      assert.equal(inputs.videoSeconds, 41.0);
      assert.equal(inputs.maxVolumeDb, -3.2);
      assert.deepEqual(probed, [['duration', '/tmp/fake.mp4'], ['volume', '/tmp/fake.mp4']]);
    });
  });

  describe('dashboard helpers', () => {
    it('matches matrix job names with format suffixes and avoids prefix collisions', () => {
      const jobs = [
        { id: 1, name: 'publish (channel10, short)' },
        { id: 2, name: 'publish (channel1, long)' },
        { id: 3, name: 'publish (channel1, short)' }
      ];
      assert.equal(findChannelJob(jobs, 'channel1', 'short')?.id, 3);
      assert.equal(findChannelJob(jobs, 'channel1', 'long')?.id, 2);
      assert.equal(findChannelJob(jobs, 'channel2', 'short'), null);
    });

    it('computes sorted upcoming UTC runs across weekday and daily crons', () => {
      const runs = nextCronRuns(['0 14,22 * * *', '0 16 * * 2,4,6'], 4, new Date('2026-12-15T13:00:00Z'));
      assert.deepEqual(runs, [
        '2026-12-15T14:00:00.000Z',
        '2026-12-15T16:00:00.000Z',
        '2026-12-15T22:00:00.000Z',
        '2026-12-16T14:00:00.000Z'
      ]);
    });
  });
});
