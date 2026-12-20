// Step 2 - write the video as a STORYBOARD: an ordered list of scenes, each
// with the exact narration spoken over it and a self-contained image prompt
// for what's on screen. Because voice is synthesized per scene (step 4),
// every image is on screen exactly while its own words are spoken - no
// after-the-fact alignment heuristics needed.
//
// Short: one call. Long: an outline call, then one call per section that
// gets the previous section's tail for continuity (a single 1,000-word ask
// reliably undershoots). Fail loud if the total is too short.
import { completeJSON, MOCK } from '../lib/llm.js';
import { writeStory } from '../lib/bedtime.js';
import { CAST, COLORS, MOODS, PLACES, PROPS } from '../lib/cartoon.js';

const isCartoon = (channel) => channel.visualStyle === 'cartoon';

const LIMITS = {
  short: { minWords: 90, targetWords: '120-150', scenes: '7-9', sceneSentences: '1-2' },
  long: { minWords: 650, sectionWords: '150-190', sectionMin: 110, sectionScenes: '5-7', sections: 6 }
};
// Toddler content uses 4-8 word sentences, so the same 50 seconds holds far
// fewer words (run #463: 53-64 words per short and ~55 per long section, vs 90/110 floors).
const BABY_LIMITS = {
  // floors set from what the model actually writes in this style (~50-65
  // words per short / per long section); ~330 toddler-pace words ≈ 3 minutes
  short: { minWords: 50, targetWords: '80-110', scenes: '8-10', sceneSentences: '2-3 very short' },
  long: { minWords: 300, sectionWords: '90-130', sectionMin: 45, sectionScenes: '6-8', sections: 6 }
};
// A channel can stretch its long format with "longLimits" in channels.json
// (e.g. 9 sections for a ~10-minute documentary). Videos over 8 minutes can
// carry mid-roll ads, which is where long-form revenue comes from.
export function limitsFor(channel, format) {
  const base = (channel.contentStyle === 'babyLearning' ? BABY_LIMITS : LIMITS)[format];
  if (format === 'long' && channel.longLimits) return { ...base, ...channel.longLimits };
  const variant = channel.shortVariant;
  if (format === 'short' && variant?.targetWords) {
    return { ...base, minWords: variant.minWords, targetWords: variant.targetWords, scenes: variant.scenes || base.scenes };
  }
  return base;
}

const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
const totalWords = (scenes) => scenes.reduce((n, s) => n + words(s.narration), 0);

// The kids Shorts that get millions of views tell one tiny story with a
// recurring cast: a problem ("Oh no!"), a healthy habit that fixes it, and a
// count or a colour learned on the way.
function cartoonVoiceRules() {
  return `Audience: toddlers (ages 2-5), watched with a parent.
- Cast (use only these, by name): ${Object.values(CAST).join('; ')}.
- Story shape, in this order:
  1. First sentence is the problem, said with surprise ("Oh no!", "Uh oh!", "Ouch!") and naming who has it. No greeting.
  2. The habit that fixes it, shown step by step, with the child invited to copy each step.
  3. Count out loud with the child (or name colours or shapes) WHILE doing the habit, one number per beat.
  4. Happy ending: the problem is gone and a character praises the child.
  5. Last line invites the child to sing or do it again.
- Very short sentences (3-8 words), simple words, playful sounds, lots of repetition of the key line.
- Germy is silly, never scary, and always leaves when the habit is done.
- Warm and cheerful. Nothing frightening, no real injuries or blood, no medicine or doctor advice beyond everyday habits.
- Write only spoken words: no stage directions, labels or emojis.`;
}

function voiceRules(channel) {
  if (isCartoon(channel)) return cartoonVoiceRules();
  if (channel.contentStyle === 'babyLearning') {
    return `Audience: babies and toddlers (ages 1-4), watched with a parent.
- The first sentence names this video's song or object. No "welcome to the video".
- Very short sentences (4-8 words), simple words, lots of gentle repetition.
- Allow a quiet beat for the child to answer before a clear visual reveal. Use interactive prompts built from THIS topic's own characters and objects
  (ask the child to copy an action, name something, or sing a line).
- This video is ONE mini-lesson or mini-story, not a generic counting loop.
  Count only when the topic itself is a counting song.
- Stay on the topic's own skill: only count if the topic is about counting,
  only teach colors/shapes/animal sounds if the topic is about those.
- Use the rhyme's own characters. Do not invent a host, farmer or narrator
  character with a name, and do not move the story to a farm unless the
  topic is set on one.
- Warm, cheerful praise. Nothing scary, sad or complex.
- For a nursery rhyme topic, include the traditional public-domain lyrics.
- End with a happy goodbye and an invitation to sing again.`;
  }
  const brief = channel.shortVariant?.id === 'brief' || channel.shortVariant?.id === 'override'
    ? `\n- Spoken length about ${channel.shortVariant.seconds || '25-35'} seconds. Do not pad.`
    : '';
  return `- Shape, in this order:
  1. Open on an observable puzzle, a concrete result or a supported measurement in the first three seconds. Vary the opening. A number is optional. No intro, no "did you know", no hype.
  2. Explain how or why it works, one step at a time, with a demonstration or a specific comparison that viewers can follow visually. Give the viewer a chance to predict the outcome before revealing why.
  3. Add the surprising caveat or the context that complicates the headline.
  4. End on a crisp factual conclusion. A short question is allowed only when it follows from the fact. Do not ask viewers to subscribe, like, or follow.
- Objective documentary tone. Present tense, clear, no exclamation marks.
- Only claims you are confident are true; no invented statistics or precise numbers you can't back.
- Never invent people, quotes, studies, or institutions. Name a researcher, study, or year only when it is real and well documented; otherwise say "researchers" or "engineers".
- Name only historical figures who are central to this topic. Never name or quote a modern expert: no "Dr." or "Professor" commentators.
- Reach the length with real explanation, history, and context, never with made-up detail.
- Do not attach a fact to a place or country it is not about.
- Write only spoken words: no stage directions, labels, emojis or parentheticals.${brief}`;
}

// Asking a facts channel for "recurring characters" made the model invent
// named scientists, and the picture search then found real people.
function bibleSubjects(channel) {
  return channel.contentStyle === 'babyLearning' ? 'characters/places/objects' : 'places, objects, and light (no people)';
}

function cartoonVisualRules() {
  return `Each scene is drawn by our own cartoon renderer from a "cartoon" spec. Use ONLY these values:
- "place": one of ${PLACES.join(', ')}. Keep the same place across scenes unless the story moves.
- "cast": 1-3 of {"who": ${Object.keys(CAST).join('|')}, "mood": ${MOODS.join('|')}}; the one the line is about goes first.
- "prop": one of ${PROPS.join(', ')}.
- "count": 0, or the number being counted in THIS scene (1-10); that many props are drawn.
- "color": "" or one of ${Object.keys(COLORS).join(', ')} (the prop's colour, when colours are taught).
- "caption": 1-3 big words shown on screen: the number, the sound or the key word of this scene (e.g. a number, "Scrub!", "Uh oh"). Vary it.
Moods follow the story: the problem scenes are surprised, sad or ouch; the fix is happy; the ending is excited.
"visual" is one short sentence saying what the spec shows.`;
}

function visualRules(channel) {
  if (isCartoon(channel)) return cartoonVisualRules();
  return `Each scene's "visual" describes what is on screen for stock/illustration search:
- Describe ONE clear moment: main subject, what it's doing, setting, camera angle, lighting.
- Must depict what THAT scene's narration is about - concrete and specific to this topic.
- Repeat key ${channel.contentStyle === 'babyLearning' ? 'character/place' : 'place/object'} details from "visualBible" so images stay consistent.${channel.contentStyle === 'babyLearning' ? '' : `
- Name a person only if this scene's narration names that historical figure. Show anyone else by role ("an engineer", "a mason"), never by name: the name is used to search for photos and returns a real stranger.`}
- No text, letters, numbers, captions, logos, watermarks or split panels in the image.
- No real identifiable people's faces, no gore, nothing unsafe for ${channel.madeForKids ? 'young children' : 'a general audience'}.
- The FIRST scene shows the payoff's subject large in the frame. No presenter and no title card.
- Vary shots (wide, close-up, overhead, low angle) across scenes.`;
}

const sceneShape = (channel) => isCartoon(channel)
  ? '{"narration": "...", "visual": "...", "cartoon": {"place": "...", "cast": [{"who": "...", "mood": "..."}], "prop": "...", "count": 0, "color": "", "caption": "..."}}'
  : '{"narration": "...", "visual": "..."}';

const cartoonBible = () => `Recurring cast: ${Object.values(CAST).join('; ')}. Bright flat cartoon, thick dark outlines.`;

function cleanScenes(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((s) => ({
      narration: String(s?.narration || '').replace(/\s+/g, ' ').trim(),
      visual: String(s?.visual || '').replace(/\s+/g, ' ').trim(),
      ...(s?.cartoon && typeof s.cartoon === 'object' ? { cartoon: s.cartoon } : {})
    }))
    .filter((s) => s.visual && (s.narration || s.narration === ''));
}

// Same sentence 3+ times usually means the model looped (refrains in baby
// content are expected, so that style gets a higher threshold).
function hasLoopedContent(scenes, tolerant) {
  const counts = new Map();
  for (const sentence of scenes.map((s) => s.narration).join(' ').toLowerCase().split(/[.!?]+/)) {
    const key = sentence.replace(/[^a-z0-9 ]/g, '').trim();
    if (key.split(' ').length < 5) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.values()].some((n) => n >= (tolerant ? 6 : 3));
}

function mockScenes(topic, n, prefix = '') {
  const who = Object.keys(CAST);
  return Array.from({ length: n }, (_, i) => ({
    narration: `${prefix}Scene ${i + 1} about ${topic}. ${prefix}detail number ${i + 1} is the surprising part that keeps you watching until the end.`,
    visual: `${topic}, moment ${i + 1}, wide cinematic shot`,
    cartoon: {
      place: PLACES[i % PLACES.length],
      cast: [{ who: who[i % who.length], mood: MOODS[i % MOODS.length] }, ...(i % 2 ? [{ who: who[(i + 1) % who.length], mood: 'happy' }] : [])],
      prop: PROPS[1 + (i % (PROPS.length - 1))],
      count: i % 3 === 1 ? (i % 10) + 1 : 0,
      color: '',
      caption: i % 3 === 1 ? '' : `Step ${i + 1}!`
    }
  }));
}

async function shortScript(channel, topicInfo) {
  const L = limitsFor(channel, 'short');
  let best = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await completeJSON(`
Write a YouTube Short for "${channel.name}" (${channel.niche}).
Topic: ${topicInfo.topic}
Angle: ${topicInfo.angle}
${topicInfo.trailerFor ? `This Short is a teaser for the channel's full documentary "${topicInfo.trailerFor.title}". Tell ONE gripping moment from that story, not a summary of all of it. The last scene says the full documentary is on this channel. Do not say "link" or "description".\n` : ''}
Narration rules (total ${L.targetWords} words${channel.shortVariant?.seconds ? `, about ${channel.shortVariant.seconds} seconds spoken` : ', about 50 seconds spoken'}):
${voiceRules(channel)}

Split it into ${L.scenes} scenes of ${L.sceneSentences} sentences each.
${visualRules(channel)}
${best ? `\nYour previous attempt was only ${totalWords(best.scenes)} words - write the full ${L.targetWords}.` : ''}

Return JSON: {
  "visualBible": "1-2 sentences fixing the look of recurring ${bibleSubjects(channel)}",
  "scenes": [${sceneShape(channel)}]
}`.trim(), {
      maxTokens: isCartoon(channel) ? 2400 : 1600,
      mock: () => ({ visualBible: `${topicInfo.topic}, consistent look`, scenes: mockScenes(topicInfo.topic, 8) })
    });
    const scenes = cleanScenes(out.scenes);
    const candidate = { visualBible: isCartoon(channel) ? cartoonBible() : String(out.visualBible || ''), scenes };
    if (hasLoopedContent(scenes, channel.contentStyle === 'babyLearning')) {
      console.warn(`[script] attempt ${attempt + 1} repeated itself, retrying`);
      continue;
    }
    if (!best || totalWords(scenes) > totalWords(best.scenes)) best = candidate;
    if (totalWords(scenes) >= L.minWords && scenes.length >= 5) break;
    console.warn(`[script] attempt ${attempt + 1}: ${totalWords(scenes)} words / ${scenes.length} scenes, retrying`);
  }
  if (!best || totalWords(best.scenes) < L.minWords) {
    throw new Error(`[script] short narration too short (${best ? totalWords(best.scenes) : 0}/${L.minWords} words) - aborting`);
  }
  return best;
}

// A section's floor is its share of the words the video still needs, never
// below sectionMin. Models write near the bottom of a range, so 9 sections
// that each clear sectionMin (120) can still miss a 1,350 total.
export function sectionFloor(L, wordsSoFar, sectionsLeft) {
  const share = Math.ceil(Math.max(0, L.minWords - wordsSoFar) / Math.max(1, sectionsLeft));
  return Math.max(L.sectionMin, share);
}

// Resending the same prompt after a short draft usually returns another short
// draft, and each retry spends one of the free tier's daily requests. Hand the
// draft back with its word count so the model extends it instead.
export function expandNote(draft, floor) {
  if (!draft.length) return '';
  const count = totalWords(draft);
  return `
Your previous draft of this section is only ${count} words, at least ${Math.max(1, floor - count)} too few:
${draft.map((s, i) => `${i + 1}. ${s.narration}`).join('\n')}
Return the whole section again, longer: keep what works and add one or two sentences of explanation or context to most scenes. Add no new names, numbers, or studies.
`;
}

async function longScript(channel, topicInfo) {
  const L = limitsFor(channel, 'long');
  const outline = await completeJSON(`
Plan a ${L.sections}-section long-form YouTube video (about ${L.minutes || 7} minutes) for "${channel.name}" (${channel.niche}).
Topic: ${topicInfo.topic}
Angle: ${topicInfo.angle}

Section 1 opens with the hook; the last section wraps up. Each section covers a DIFFERENT sub-point
so nothing is repeated. Also write a "visualBible" fixing the look of recurring ${bibleSubjects(channel)}.

Return JSON: {"visualBible": "...", "sections": [{"heading": "...", "brief": "2 sentences on what this section covers"}]}`.trim(), {
    maxTokens: 900,
    mock: () => ({ visualBible: topicInfo.topic, sections: Array.from({ length: L.sections }, (_, i) => ({ heading: `Part ${i + 1}`, brief: `Point ${i + 1}` })) })
  });
  const sections = (outline.sections || []).slice(0, Math.max(8, L.sections));
  if (sections.length < 3) throw new Error('[script] outline had fewer than 3 sections');

  const scenes = [];
  for (const [i, section] of sections.entries()) {
    const tail = scenes.slice(-2).map((s) => s.narration).join(' ');
    const floor = sectionFloor(L, totalWords(scenes), sections.length - i);
    let sectionScenes = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const out = await completeJSON(`
You are writing section ${i + 1} of ${sections.length} of a long-form video for "${channel.name}" (${channel.niche}).
Topic: ${topicInfo.topic}
Full outline: ${sections.map((s, j) => `${j + 1}. ${s.heading}`).join(' | ')}
THIS section: "${section.heading}" - ${section.brief}
Visual bible: ${outline.visualBible}
${tail ? `The previous section ended with: "${tail}" - continue smoothly, do not repeat it.` : 'This is the opening - start with the hook.'}
${i < sections.length - 1 ? 'Do NOT wrap up the video yet.' : 'This is the final section - wrap up.'}

Narration rules (${L.sectionWords} words for this section; write AT LEAST ${floor} words - count them):
${voiceRules(channel)}

Split this section into ${L.sectionScenes} scenes of 1-3 sentences.
${visualRules(channel)}

${expandNote(sectionScenes, floor)}
Return JSON: {"scenes": [${sceneShape(channel)}]}`.trim(), {
        maxTokens: isCartoon(channel) ? 2000 : 1400,
        mock: () => ({ scenes: mockScenes(topicInfo.topic, 6, `Part ${i + 1} `) })
      });
      const candidate = cleanScenes(out.scenes);
      if (hasLoopedContent([...scenes, ...candidate], channel.contentStyle === 'babyLearning')) {
        console.warn(`[script] section ${i + 1} attempt ${attempt + 1} repeats earlier narration, retrying`);
        continue;
      }
      if (totalWords(candidate) > totalWords(sectionScenes)) sectionScenes = candidate;
      if (totalWords(candidate) >= floor) break;
      console.warn(`[script] section ${i + 1} attempt ${attempt + 1} short (${totalWords(candidate)} words), retrying`);
    }
    scenes.push(...sectionScenes);
  }
  const total = totalWords(scenes);
  if (!MOCK && total < L.minWords) throw new Error(`[script] long narration too short (${total}/${L.minWords} words) - aborting`);
  if (hasLoopedContent(scenes, channel.contentStyle === 'babyLearning')) {
    throw new Error('[script] long narration repeats itself - aborting');
  }
  return { visualBible: isCartoon(channel) ? cartoonBible() : String(outline.visualBible || ''), scenes };
}

// Sung-recording videos (bundled nursery audio): no narration, just a
// sequence of visuals following the rhyme.
async function visualsOnly(channel, topicInfo, count) {
  const out = await completeJSON(`
Plan ${count} illustrations for a toddler sing-along video of "${topicInfo.topic}".
Follow the traditional rhyme's story in order, one moment per illustration, then
playful variations of the main characters for the remaining ones.${isCartoon(channel) ? `\nCast (use only these, by name): ${Object.values(CAST).join('; ')}.` : ''}
For each, give "lyric" (the matching line of the rhyme or "" if none) and "visual".
${visualRules(channel)}

Return JSON: {"visualBible": "...", "scenes": [${isCartoon(channel) ? sceneShape(channel).replace('"narration": "..."', '"lyric": "..."') : '{"lyric": "...", "visual": "..."}'}]}`.trim(), {
    maxTokens: Math.min(3200, Math.max(1800, count * 90)),
    mock: () => ({
      visualBible: isCartoon(channel) ? cartoonBible() : topicInfo.topic,
      scenes: mockScenes(topicInfo.topic, count).map((s) => ({
        lyric: '',
        visual: s.visual,
        ...(isCartoon(channel) ? { cartoon: s.cartoon } : {})
      }))
    })
  });
  const scenes = (out.scenes || []).map((s) => ({
    narration: '', caption: String(s.lyric || ''), visual: String(s.visual || '').trim(),
    ...(s?.cartoon && typeof s.cartoon === 'object' ? { cartoon: s.cartoon } : {})
  }))
    .filter((s) => s.visual);
  const minScenes = Math.min(count, Math.max(4, Math.floor(count * 0.5)));
  if (scenes.length < minScenes) throw new Error(`[script] too few sing-along scenes (${scenes.length}/${minScenes})`);
  return { visualBible: isCartoon(channel) ? cartoonBible() : String(out.visualBible || ''), scenes, sung: true };
}

export async function generateScript(channel, topicInfo, { sungSceneCount } = {}) {
  if (channel.contentStyle === 'bedtime') return writeStory(channel, topicInfo);
  if (sungSceneCount) return visualsOnly(channel, topicInfo, sungSceneCount);
  const script = channel.format === 'long' ? await longScript(channel, topicInfo) : await shortScript(channel, topicInfo);
  script.narration = script.scenes.map((s) => s.narration).join(' ');
  return script;
}
