import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audienceRows, rankPillars } from '../src/lib/growth.js';
import { firstWeekSnapshot, viewsAt7Days } from '../src/lib/poolPolicy.js';
import { spawnSync } from 'node:child_process';

test('day 7 counts exclude late lifetime totals and preserve measured zero', () => {
  const publishedAt = '2026-12-01',
    early = '2026-12-02',
    late = '2026-12-10',
    day = '2026-12-08';
  const empty = firstWeekSnapshot(null, publishedAt, 15, early);
  assert.equal(empty.viewsAt7d, null);
  assert.equal(firstWeekSnapshot(empty, publishedAt, 87, day).viewsAt7d, 87);
  assert.equal(firstWeekSnapshot(null, publishedAt, 120, late).viewsAt7d, null);
  const zero = firstWeekSnapshot(null, publishedAt, 0, day);
  assert.equal(
    firstWeekSnapshot({ ...zero, publishedAt }, publishedAt, 20, late)
      .viewsAt7d,
    0,
  );
  assert.equal(
    viewsAt7Days(
      { publishedAt, viewsAt7d: 120, viewsAt7dFetchedAt: late },
      new Date(late),
    ),
    null,
  );
  assert.equal(
    viewsAt7Days({ publishedAt, viewCount: 500 }, new Date(late)),
    null,
  );
});
test('audience report isolates formats and handles reordered columns and duplicates', async () => {
  const report = await audienceRows({}, new Date('2026-12-19'), {
    reports: {
      query: async (q) => {
        assert.equal(q.dimensions, 'video');
        assert.equal(q.startDate, '2026-11-19');
        assert.equal(q.endDate, '2026-12-16');
        return {
          data: {
            columnHeaders: [
              'video',
              'views',
              'subscribersGained',
              'estimatedMinutesWatched',
              'averageViewPercentage',
            ].map((name) => ({ name })),
            rows: [
              ['abc', 100, 1, 40, 80],
              ['def', 300, 5, 60, 60],
              ['xyz', 1000, 500, 10, 30],
            ],
          },
        };
      },
    },
  });
  const items = ['abc', 'def', 'abc', 'xyz'].map((id) => ({
    url: 'https://youtu.be/' + id,
    pillar: 'travel',
    format: id === 'xyz' ? 'long' : 'short',
  }));
  assert.deepEqual(rankPillars(items, 'short', report), [
    {
      pillar: 'travel',
      videos: 2,
      views: 400,
      minutes: 100,
      gained: 6,
      meanPercent: 65,
      subsPer1000: 15,
      enough: false,
    },
  ]);
});
test('a mock cannot upload even if dry-run was omitted', () => {
  const result = spawnSync(
    process.execPath,
    ['src/run-pipeline.js', 'channel1', 'short'],
    { env: { ...process.env, MOCK_AI: '1', DRY_RUN: '0' }, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /preview-only/);
});
test('rejects title reuse even after punctuation and capitalization changes', async () => {
  const { assertFreshTitle } = await import('../src/run-pipeline.js');
  const history = { videos: [{ title: 'How Wheels Roll!' }] };
  assert.throws(
    () => assertFreshTitle('HOW wheels roll?', history),
    /duplicate/,
  );
  assert.doesNotThrow(() =>
    assertFreshTitle('How Wheels Turn Corners', history),
  );
});
test('preview narration cannot enter the public studio route', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/studio.js', 'channel1', '--local-wav', '--publish'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Preview only/);
});
