import { growthHint } from '../lib/growth.js';
// Step 1 - pick the topic from the pillar that is most under its target
// share. The model returns sourceIndex, not a paraphrased pool string.
// Pool items get no "invent something else" escape hatch.
import { fetchPillarShorts } from '../lib/trends.js';
import { completeJSON } from '../lib/llm.js';
import { poolPerformanceHint, loadAnalytics } from '../lib/analytics.js';
import {
  eligiblePool, pickPillar, retirementList, partNumber, normalizePool
} from '../lib/poolPolicy.js';

const MAX_CANDIDATES = 12;

const STOP = new Set('the a an of to in on and or is are was its it that this with for from by at as be you your why how what if than but'.split(' '));
export function topicWords(text) {
  return new Set(String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(es|s)$/, '') : w)));
}
function overlap(a, b) {
  const wa = topicWords(a);
  let n = 0;
  for (const w of topicWords(b)) if (wa.has(w)) n++;
  return n;
}

function leastRecent(items, videos) {
  const lastUsed = new Map();
  (videos || []).forEach((v, i) => { if (v.sourcePoolItem) lastUsed.set(v.sourcePoolItem, i); });
  return [...items].sort((a, b) => (lastUsed.get(a.topic) ?? -1) - (lastUsed.get(b.topic) ?? -1));
}

export async function discoverTopic(channel, history, now = new Date()) {
  const analytics = await loadAnalytics(channel.id);
  const retired = retirementList((analytics?.videos || []).filter(v => v.format === channel.format), now);
  for (const item of retired) {
    console.warn(`[topic] retired "${item.topic}" — median ${Math.round(item.median)} views at 7 days over ${item.uses} uses`);
  }
  const pool = normalizePool(channel);
  const eligible = eligiblePool(channel, history, { retired, now });
  const pillar = pickPillar(channel, history, pool);
  let inPillar = pillar ? eligible.filter((item) => item.pillar === pillar.id) : eligible;
  if (inPillar.length < 4) inPillar = eligible;
  if (channel.contentStyle === 'bedtime') {
    const recent = new Set((history.videos || []).slice(-45).map((v) => v.sourcePoolItem));
    const fresh = inPillar.filter((item) => !recent.has(item.topic));
    inPillar = fresh.length ? fresh : eligible.filter((item) => !recent.has(item.topic));
    if (!inPillar.length) inPillar = eligible;
  }
  const ordered = leastRecent(inPillar, history.videos).slice(0, MAX_CANDIDATES);

  let trends = [];
  if (channel.useLiveTrends && pillar) {
    trends = await fetchPillarShorts(channel, pillar);
  }
  const candidates = [
    ...ordered.map((item) => ({ ...item, text: item.topic, kind: 'pool' })),
    ...trends.map((text) => ({ text, kind: 'trend', topic: text, pillar: pillar?.id || '', hook: '' }))
  ];
  if (!candidates.length) throw new Error('[topic] no candidates (empty pool and no trends)');

  const hint = await poolPerformanceHint(channel.id, history, false, { pool, format: channel.format });
  const growth = await growthHint(channel, history);
  if (channel.contentStyle === 'bedtime') {
    const list = ordered.map((item, i) => `${i + 1}. ${item.topic} — ${item.hook}`);
    const choice = await completeJSON(`Choose an unused or least recently used original bedtime story for children aged 3–6. Prefer a gentle discovery with a distinct ending. Pick by index only. Return JSON {"sourceIndex":1}. Recent titles: ${JSON.stringify((history.videos || []).slice(-14).map((v) => v.title))}
${list.join('\n')}
${hint}
${growth}`, { maxTokens: 150, mock: () => ({ sourceIndex: 1 }) });
    const item = ordered[Number(choice.sourceIndex) - 1];
    if (!item) throw Error('[topic] no valid story selected');
    return { ...item, sourcePoolItem: item.topic, angle: item.hook, part: partNumber(history.videos, item.topic) };
  }
  const recentTitles = (history.videos || []).slice(-12).map((v) => v.title);
  const mix = (channel.pillars || []).map((p) => `${p.label} ${Math.round(p.share * 100)}%`).join(', ');

  const picked = await completeJSON(`
You are the content strategist for the YouTube channel "${channel.name}".
Niche: ${channel.niche}
Format: ${channel.format === 'short' ? 'YouTube Short (vertical)' : 'long-form video'}
Target pillar for THIS video: ${pillar ? `${pillar.label} (${pillar.id})` : 'any'}
Pillar mix for the channel: ${mix || '(none)'}

Candidates (P = from the pool, T = a recent highly viewed Short in this pillar):
${candidates.map((c, i) => `${i + 1}. [${c.kind === 'pool' ? 'P' : 'T'}] ${c.text}${c.hook ? ` — hook: ${c.hook}` : ''}`).join('\n')}
${hint}
${growth}

Recently published (do not repeat these subjects):
${recentTitles.map((t) => `- ${t}`).join('\n') || '(none)'}

Rules:
- Prefer the target pillar. A [P] pick must stay on that candidate's specific subject. Sharpen the hook. Do not swap in a different subject.
- A [T] pick is only allowed when it genuinely fits the target pillar. No gossip, politics, or score recaps.
- The topic must be visual.${channel.contentStyle === 'babyLearning'
    ? '\n- Toddler channel: one distinct mini-lesson or mini-story. Do not turn every video into counting.'
    : ''}

Return JSON: {"sourceIndex": <integer from the list>, "topic": "...", "angle": "one sentence on the hook"}
`.trim(), {
    maxTokens: 400,
    mock: () => ({ sourceIndex: 1, topic: candidates[0].text, angle: candidates[0].hook || `A quick visual look at ${candidates[0].text}` })
  });

  const idx = Number(picked.sourceIndex);
  let chosen = Number.isInteger(idx) && idx >= 1 && idx <= candidates.length ? candidates[idx - 1] : null;
  const topic = String(picked.topic || chosen?.text || '').trim();
  if (topic) {
    const best = candidates
      .map((c) => ({ c, score: overlap(c.text, topic) }))
      .sort((a, b) => b.score - a.score)[0];
    const chosenScore = chosen ? overlap(chosen.text, topic) : 0;
    if (best && best.score > chosenScore) {
      console.warn(`[topic] sourceIndex ${idx} ("${chosen?.text}") doesn't match topic "${topic}" - using "${best.c.text}"`);
      chosen = best.c;
    }
  }
  if (!topic) throw new Error('[topic] model returned no topic');
  const sourcePoolItem = chosen?.kind === 'pool' ? chosen.text : null;
  return {
    topic,
    angle: String(picked.angle || chosen?.hook || '').trim(),
    hook: chosen?.hook || '',
    sourcePoolItem,
    audio: chosen?.audio || '',
    pillar: chosen?.pillar || pillar?.id || '',
    part: partNumber(history.videos, sourcePoolItem),
    trend: chosen?.kind === 'trend' ? chosen.text : null
  };
}
