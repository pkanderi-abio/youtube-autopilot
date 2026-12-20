// Monthly pool refresh. The model proposes new items for each pillar from the
// recent winners, then a second call drops anything it cannot stand behind.
// The result is data/pending-pool-<channel>.json for a human to review.
// It is not copied into channels.json.
import 'dotenv/config';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import { completeJSON } from '../src/lib/llm.js';
import { loadAnalytics, buildPerformanceHint } from '../src/lib/analytics.js';
import { normalizePool } from '../src/lib/poolPolicy.js';
import { assertGeminiConfigured } from '../src/lib/gemini.js';

const PER_PILLAR = 20;

async function propose(channel, pillar, hint, existing) {
  const drafted = await completeJSON(`
Propose ${PER_PILLAR} new YouTube topics for "${channel.name}" in the pillar "${pillar.label}".
Niche: ${channel.niche}
Do not repeat any existing topic:
${existing.slice(0, 80).map((t) => `- ${t}`).join('\n') || '(none)'}
${hint}

Each item needs a specific hook a viewer can see. ${channel.contentStyle === 'bedtime'
    ? 'Original gentle bedtime fiction for Bella the bunny, Dot the dinosaur or Pip. A small wish and a peaceful resolution. No songs or lessons.'
    : channel.contentStyle === 'babyLearning'
    ? 'Public-domain rhymes and original toddler lessons only. No copyrighted songs.'
    : 'Only claims you are confident are true. Name the real place.'}
Return JSON: {"items": [{"topic": "...", "hook": "..."}]}
`.trim(), { maxTokens: 2500, mock: () => ({ items: [] }) });

  const checked = await completeJSON(`
${channel.contentStyle === 'bedtime' ? 'Screen these fictional stories for originality, age suitability, calm endings and a distinct plot. Allow talking animals. Remove songs and frightening stories.' : 'Fact-check these proposed topics.'} Channel "${channel.name}". Drop any claim you cannot defend, any wrong place, and any copyrighted song.
${JSON.stringify(drafted.items || []).slice(0, 8000)}
Return JSON: {"items": [{"topic": "...", "hook": "..."}]}
`.trim(), { maxTokens: 2500, mock: () => ({ items: drafted.items || [] }) });

  return (checked.items || []).slice(0, PER_PILLAR).map((item) => ({
    topic: String(item.topic || '').trim(),
    hook: String(item.hook || '').trim(),
    pillar: pillar.id
  })).filter((item) => item.topic);
}

async function main() {
  assertGeminiConfigured();
  const channels = JSON.parse(await readFile(path.resolve('config/channels.json'), 'utf8')).channels;
  for (const channel of channels) {
    const pool = normalizePool(channel);
    const analytics = await loadAnalytics(channel.id);
    const hint = buildPerformanceHint({ videos: analytics?.videos || [], pool });
    const existing = pool.map((item) => item.topic);
    const pending = [];
    for (const pillar of channel.pillars || []) {
      const items = await propose(channel, pillar, hint, existing.concat(pending.map((p) => p.topic)));
      pending.push(...items);
      console.log(`[pool] ${channel.id} ${pillar.id}: ${items.length} pending items`);
    }
    const out = {
      channelId: channel.id,
      generatedAt: new Date().toISOString(),
      note: 'Review only. These items are not live until a person copies them into config/channels.json.',
      items: pending
    };
    await writeFile(path.resolve('data', `pending-pool-${channel.id}.json`), JSON.stringify(out, null, 2));
  }
}

main().catch((error) => {
  console.error('[pool] FAILED:', error.message || error);
  process.exit(1);
});
