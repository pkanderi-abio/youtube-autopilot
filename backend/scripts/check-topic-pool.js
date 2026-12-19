// Checks every channel's topicPool in config/channels.json before a pool
// change is merged: pillar exists, channel2-style audio exists in the nursery
// manifest, season is one the pipeline understands, no duplicate or
// near-duplicate topics. Used by the TubeAlfred research PRs (see
// research/README.md). Exits 1 with one line per problem.
import { readFile } from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { normalizePoolItem } from '../src/lib/poolPolicy.js';

const KNOWN_SEASONS = new Set(['', 'december']);

function key(topic) {
  return topic.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function checkChannels(channels, audioFiles = new Set()) {
  const problems = [];
  for (const channel of channels) {
    const pillars = new Set((channel.pillars || []).map((p) => p.id));
    const seen = new Map();
    (channel.topicPool || []).forEach((raw, i) => {
      const item = normalizePoolItem(raw);
      const where = `${channel.id} topicPool[${i}]`;
      if (!item.topic) { problems.push(`${where}: empty topic`); return; }
      if (pillars.size && !pillars.has(item.pillar)) problems.push(`${where}: unknown pillar "${item.pillar}"`);
      if (!KNOWN_SEASONS.has(item.season)) problems.push(`${where}: unknown season "${item.season}"`);
      if (channel.contentStyle === 'babyLearning' && !item.audio) problems.push(`${where}: missing audio`);
      if (item.audio && !audioFiles.has(item.audio)) problems.push(`${where}: audio "${item.audio}" not in nursery manifest`);
      const k = key(item.topic);
      if (seen.has(k)) problems.push(`${where}: duplicate of topicPool[${seen.get(k)}] "${item.topic}"`);
      else seen.set(k, i);
    });
  }
  return problems;
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { channels } = JSON.parse(await readFile(path.join(root, 'config/channels.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(root, 'audio/nursery-manifest.json'), 'utf8'));
  const audio = new Set((manifest.recordings || []).map((r) => r.filename));
  const problems = checkChannels(channels, audio);
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`topic pools ok (${channels.map((c) => `${c.id}: ${(c.topicPool || []).length}`).join(', ')})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
