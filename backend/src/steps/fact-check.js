// One model pass over the script, title, and description before any voice
// or stills are spent. A wrong place or a wrong number is fixed in place.
// A second failure aborts the run.
import { completeJSON, MOCK } from '../lib/llm.js';

export function applyFactFix(script, seo, fix) {
  if (!fix || typeof fix !== 'object') return { script, seo };
  if (fix.title) seo.title = String(fix.title).trim();
  if (fix.description) seo.description = String(fix.description).trim();
  if (Array.isArray(fix.scenes)) {
    // Changed scenes carry their index (a long script is too big to echo
    // back whole). Entries without one are positional.
    fix.scenes.forEach((scene, position) => {
      const i = Number.isInteger(scene?.index) ? scene.index : position;
      if (!script.scenes[i]) return;
      if (scene?.narration) script.scenes[i].narration = String(scene.narration).replace(/\s+/g, ' ').trim();
      if (scene?.visual) script.scenes[i].visual = String(scene.visual).replace(/\s+/g, ' ').trim();
    });
    if (!script.sung) script.narration = script.scenes.map((s) => s.narration).filter(Boolean).join(' ');
  }
  return { script, seo };
}

function prompt(channel, script, seo) {
  const scenes = script.scenes.map((s, i) => `${i}. ${s.narration || s.caption || ''} | visual: ${s.visual || ''}`).join('\n');
  return `Fact-check this ${channel.format} video for "${channel.name}" before it is produced.
Niche: ${channel.niche}

Title: ${seo.title}
Description: ${seo.description}
Scenes:
${scenes}

Rules:
- Every number, place, and mechanism must be something you are confident is true.
- Do not attach a fact to a country, city, or person it is not about. Name the real place or delete the place.
- People, quotes, studies, and institutions must be real. Replace an invented one with a general phrase ("researchers") or delete it.
- ${channel.contentStyle === 'babyLearning'
    ? 'Toddler video: public-domain lyrics only, nothing scary, and the mini-lesson must match the title.'
    : 'Facts channel: the opening line is a concrete number or measurable claim. The close is a factual conclusion, not a subscribe or like ask.'}
- If everything checks out, return {"ok": true}.
- If something is wrong, return {"ok": false, "problems": ["..."], "title": "...", "description": "...", "scenes": [{"index": 3, "narration": "...", "visual": "..."}]}. List ONLY the scenes you changed, each with its index from the list above. Omit title or description if they are fine.

Return JSON only.`;
}

export async function factCheckPackage(channel, script, seo) {
  if (MOCK) return { script, seo, ok: true };
  let currentScript = script;
  let currentSeo = seo;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await completeJSON(prompt(channel, currentScript, currentSeo), {
      maxTokens: 2200,
      temperature: 0.2,
      mock: () => ({ ok: true })
    });
    if (result?.ok !== false) {
      console.log('[fact] passed');
      return { script: currentScript, seo: currentSeo, ok: true };
    }
    console.warn(`[fact] ${ (result.problems || []).join('; ') || 'failed' } - applying corrections`);
    ({ script: currentScript, seo: currentSeo } = applyFactFix(currentScript, currentSeo, result));
  }
  throw new Error('[fact] script, title, or description still failed the location and fact check');
}
