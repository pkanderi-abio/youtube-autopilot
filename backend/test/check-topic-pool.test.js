import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'fs/promises';
import { checkChannels } from '../scripts/check-topic-pool.js';

test('the committed topic pools pass the check', async () => {
  const { channels } = JSON.parse(await readFile(new URL('../config/channels.json', import.meta.url), 'utf8'));
  const manifest = JSON.parse(await readFile(new URL('../audio/nursery-manifest.json', import.meta.url), 'utf8'));
  const audio = new Set(manifest.recordings.map((r) => r.filename));
  assert.deepEqual(checkChannels(channels, audio), []);
});

test('flags unknown pillar, missing audio, bad season and duplicates', () => {
  const channels = [
    {
      id: 'facts',
      pillars: [{ id: 'space' }],
      topicPool: [
        { topic: 'Venus Days Are Long', pillar: 'space' },
        { topic: 'venus days are long!', pillar: 'space' },
        { topic: 'Sharks Before Trees', pillar: 'oceans' },
        { topic: 'Winter Lights', pillar: 'space', season: 'july' }
      ]
    },
    {
      id: 'kids',
      contentStyle: 'babyLearning',
      pillars: [{ id: 'rhymes' }],
      topicPool: [
        { topic: 'Humpty Dumpty', pillar: 'rhymes' },
        { topic: 'Baa Baa', pillar: 'rhymes', audio: 'nope.ogg' }
      ]
    }
  ];
  const problems = checkChannels(channels, new Set(['baa.ogg']));
  assert.equal(problems.length, 5);
  assert.match(problems.join('\n'), /duplicate/);
  assert.match(problems.join('\n'), /unknown pillar "oceans"/);
  assert.match(problems.join('\n'), /unknown season "july"/);
  assert.match(problems.join('\n'), /missing audio/);
  assert.match(problems.join('\n'), /not in nursery manifest/);
});
