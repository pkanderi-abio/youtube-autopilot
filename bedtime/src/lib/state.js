// Per-channel publish history (data/history-<channel>.json), committed back
// to the repo by CI via scripts/merge-and-push-history.js. Both formats of
// a channel share one file so topics never repeat across short and long.
import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';

const KEEP = 200;
// Resolve per call so tests (and CI) can chdir before using the helpers.
const dataDir = () => path.resolve('data');

const EMPTY_HISTORY = () => ({ usedTopics: [], videos: [] });

export async function loadHistory(channelId) {
  const file = path.join(dataDir(), `history-${channelId}.json`);
  if (!existsSync(file)) return EMPTY_HISTORY();
  // Never fall back to empty here: the next publish would save over the file
  // and lose the channel's video list and topic cooldowns.
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`[state] could not read ${path.basename(file)} (${error.message}) - restore it from git before running again`);
  }
  return { usedTopics: parsed.usedTopics || [], videos: parsed.videos || [] };
}

export async function saveHistory(channelId, history) {
  const dir = dataDir();
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `history-${channelId}.json`);
  await writeFile(file, JSON.stringify({
    usedTopics: history.usedTopics.slice(-KEEP),
    videos: history.videos.slice(-KEEP)
  }, null, 2));
}
