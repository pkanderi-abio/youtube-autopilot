// Resume for dry runs: every model answer is saved as it arrives, keyed by the
// exact request. The free tier allows 100 requests a day, so a run that dies
// late must not pay for its script again. A re-run asks the same questions in
// the same order, gets the saved answers, and goes live at the first new one.
// A changed prompt, model, or topic misses the cache.
//
// Only dry runs open a cache. A published video never uses saved answers.
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import path from 'path';

export const MAX_AGE_MS = 3 * 86400000;

let cache = null;

export function openCache(file, { fresh = false, now = Date.now() } = {}) {
  cache = { file, entries: {}, asked: new Map(), hits: 0 };
  if (fresh) rmSync(file, { force: true });
  if (!existsSync(file)) return 0;
  try {
    const saved = Object.entries(JSON.parse(readFileSync(file, 'utf8')).entries || {});
    cache.entries = Object.fromEntries(saved.filter(([, entry]) => now - entry.at < MAX_AGE_MS));
  } catch (error) {
    console.warn(`[resume] ignoring unreadable ${path.basename(file)} (${error.message})`);
  }
  return Object.keys(cache.entries).length;
}

function save() {
  mkdirSync(path.dirname(cache.file), { recursive: true });
  writeFileSync(cache.file, JSON.stringify({ entries: cache.entries }));
}

// A retry can repeat a prompt word for word because the first answer was no
// good, so the nth time a request is made only matches the nth saved answer.
export async function cached(request, stage, ask) {
  if (!cache) return ask();
  const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const nth = cache.asked.get(hash) || 0;
  cache.asked.set(hash, nth + 1);
  const key = `${hash}:${nth}`;
  if (cache.entries[key]) {
    cache.hits += 1;
    return JSON.parse(JSON.stringify(cache.entries[key].answer));
  }
  const answer = await ask();
  // Saved before the caller sees it: callers edit answers in place.
  cache.entries[key] = { stage, at: Date.now(), answer: JSON.parse(JSON.stringify(answer)) };
  save();
  return answer;
}

// Quota and network failures keep everything. When a stage rejected its own
// answers, replaying them would fail the same way forever, so that stage is
// asked again and the earlier ones are kept.
export function closeCache({ error = null, stage = '' } = {}) {
  if (!cache) return { kept: 0, hits: 0 };
  const { file, entries, hits } = cache;
  if (!error) {
    rmSync(file, { force: true });
    cache = null;
    return { kept: 0, hits };
  }
  if (error.name !== 'LlmError') {
    cache.entries = Object.fromEntries(Object.entries(entries).filter(([, entry]) => entry.stage !== stage));
  }
  const kept = Object.keys(cache.entries).length;
  if (kept) save();
  else rmSync(file, { force: true });
  cache = null;
  return { kept, hits };
}
