// The only visuals path: no paid image or video model. TeslaTravel gets
// Pexels/Pixabay stock clips. Storytime gets free illustrations, then
// ffmpeg camera moves. A miss reuses another free hit or a local title card.
import path from 'path';
import { readFile, rm, writeFile } from 'fs/promises';
import sharp from 'sharp';
import { completeJSON, MOCK } from './llm.js';
import { cleanQuery, commonsCategoryFor, searchForShot, STOCK_USER_AGENT } from './stock.js';
import { anchorQueries, CANDIDATES_PER_SHOT, chooseRelevant, cleanEntity, distinctiveTokens, judgeLooks, judgeRelevance, keywordOverlap, kidsRetrySubject, kidsSearchQueries, kidsSubject, rejectionReason } from './relevance.js';
import { setUsageStage } from './gemini.js';
import { ffmpeg, probeDuration } from './ffmpeg.js';
import { mapLimit, withRetry } from './retry.js';

export const SHOT_MIN = 3;
export const SHOT_MAX = 6;

// Shots stay between 3 and 6 seconds. Sentence boundaries are kept when the
// sentence already falls in that range; a longer sentence is split.
export function planShots(narration, duration) {
  const total = Math.max(0.5, Number(duration) || 0.5);
  const sentences = String(narration || '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
  if (total <= SHOT_MAX) {
    return [{ start: 0, duration: total, sentence: sentences[0] || '' }];
  }
  const weights = (sentences.length ? sentences : ['']).map((sentence) => Math.max(1, sentence.length));
  const weightSum = weights.reduce((sum, n) => sum + n, 0);
  const split = [];
  weights.forEach((weight, i) => {
    let left = total * weight / weightSum;
    const sentence = sentences[i] || '';
    while (left > SHOT_MAX + 0.05) {
      let chunk = Math.min(SHOT_MAX, 4.5);
      if (left - chunk < SHOT_MIN) chunk = left / 2;
      split.push({ duration: chunk, sentence });
      left -= chunk;
    }
    if (left > 0.05) split.push({ duration: left, sentence });
  });
  const merged = [];
  for (const piece of split) {
    const prev = merged[merged.length - 1];
    if (prev && piece.duration < SHOT_MIN && prev.duration + piece.duration <= SHOT_MAX) {
      prev.duration += piece.duration;
    } else {
      merged.push({ ...piece });
    }
  }
  if (merged.length > 1 && merged.at(-1).duration < SHOT_MIN && merged.at(-2).duration + merged.at(-1).duration <= SHOT_MAX) {
    merged.at(-2).duration += merged.pop().duration;
  }
  let cursor = 0;
  return merged.map((piece, index) => {
    const length = index === merged.length - 1 ? Math.max(0.4, total - cursor) : piece.duration;
    const shot = { start: cursor, duration: length, sentence: piece.sentence };
    cursor += length;
    return shot;
  });
}

// Visual prompts open with a camera direction ("Wide shot of a narrow street").
// Searched as written, it finds anything wide. Drop that opening, and only when
// it really is one, so "High bridge over a gorge" is left alone.
const CAMERA_WORD = /^(?:a|an|the|of|extreme|ultra|very|wide|medium|mid|close|low|high|overhead|aerial|panoramic|tracking|establishing|bird's|birds|eye|top|down|level|interior|exterior|angle|up|shot|view|closeup|midshot)$/i;
const CAMERA_NOUN = /^(?:angle|up|shot|view|closeup|midshot)$/i;
export function stripCamera(text) {
  const clean = String(text || '').trim();
  const words = clean.replace(/[\u2010-\u2015]/g, '-').split(/\s+/);
  let n = 0;
  let noun = false;
  for (; n < words.length; n++) {
    const parts = words[n].replace(/[^a-zA-Z'-]/g, '').split('-');
    if (!parts.every((part) => CAMERA_WORD.test(part))) break;
    noun = noun || parts.some((part) => CAMERA_NOUN.test(part));
  }
  return noun && n < words.length ? words.slice(n).join(' ') : clean;
}

// The place or thing the narration keeps naming, e.g. "Baarle".
export function mainSubject(script) {
  const counts = new Map();
  for (const scene of script?.scenes || []) {
    for (const [word] of String(scene.narration || '').matchAll(/(?<=[a-z,] )[A-Z][a-z]{3,}/g)) {
      counts.set(word, (counts.get(word) || 0) + 1);
    }
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 2 ? top[0] : '';
}

const FILLER = new Set(['the', 'and', 'with', 'where', 'from', 'into', 'that', 'this', 'its', 'for', 'same', 'while', 'near', 'two', 'left', 'right', 'through', 'across']);

export function entityFromScene(scene) {
  const raw = `${stripCamera(scene?.visual)}. ${scene?.narration || ''}`;
  const hyphenated = raw.match(/\b[A-Z][a-z]+(?:-[A-Z][a-z]+)+\b/);
  const multi = raw.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/);
  const found = [hyphenated?.[0], multi?.[0]].filter(Boolean).sort((a, b) => b.length - a.length);
  return cleanEntity(found[0] || '');
}

export function fallbackQueries(scene, kids, entity = '') {
  if (kids) {
    const text = `${scene?.visual || ''} ${scene?.narration || ''} ${scene?.caption || ''}`;
    return kidsSearchQueries('', [text]);
  }
  const words = stripCamera(scene?.visual || scene?.narration || scene?.caption || '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ').split(/\s+/)
    .filter((word) => word.length > 2 && !FILLER.has(word.toLowerCase()))
    .slice(0, 5);
  const primary = words.join(' ') || 'landscape';
  const extra = [entity, ...words.slice(0, 2)].filter(Boolean).join(' ');
  const broad = entity || words.slice(0, 2).join(' ');
  return [...new Set([primary, extra, broad].filter(Boolean))].slice(0, 3);
}

export function kidsEntityFromText(text) {
  const queries = kidsSearchQueries('', [text]);
  return queries.find((query) => !/\bclipart\b/i.test(query)) || queries[0] || 'animal';
}

// A later shot may reuse a picture already accepted for this video when it
// shows the same object. A shoe buckle does not stand in for a hen.
export function reusableIllustration(entity, accepted, kids = false) {
  for (const item of accepted || []) {
    if (!item?.image && !item?.clip) continue;
    if (rejectionReason(item, { kids, entity, query: item.query || '' })) continue;
    if (!keywordOverlap(entity, item, { kids }).ok) continue;
    return item;
  }
  return null;
}

// Only a picture approved for this scene, or for the same subject, may stand
// in. Sharing words is enough for kids, whose subjects are single objects.
export function reusablePicture(sceneIndex, entity, accepted, kids = false) {
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  return accepted.find((item) => item.scene === sceneIndex)
    || accepted.find((item) => entity && same(item.entity, entity))
    || (kids ? reusableIllustration(entity, accepted, true) : null);
}

// Search terms built from the scene's own words, used when the model gives none.
function sceneTerms(scene, kids, subject, topic = '') {
  const text = `${scene.visual || ''} ${scene.narration || ''} ${scene.caption || ''}`;
  if (kids) {
    const entity = kidsRetrySubject(text, topic);
    return { entity, queries: kidsSearchQueries(entity, [text]) };
  }
  const named = entityFromScene(scene) || (subject && text.includes(subject) ? subject : '');
  const queries = fallbackQueries(scene, kids, named);
  return { entity: named || queries[0].split(' ').slice(0, 3).join(' '), queries };
}

// One broken bracket used to throw away every scene's terms. Each row is a
// flat object, so the intact ones can be read out of a malformed reply.
export function salvageKeywordRows(raw) {
  return (String(raw || '').match(/\{[^{}]*\}/g) || []).flatMap((block) => {
    try {
      const row = JSON.parse(block);
      return row.entity && Array.isArray(row.queries) ? [row] : [];
    } catch {
      return [];
    }
  });
}

function keywordPrompt(rows, script, kids) {
  return `
${kids ? `For each scene name the concrete animal or everyday object shown in THAT specific scene's narration/visual, in one or two ordinary words (e.g. "duck", "bubbles", "bathtub", "boat", "lamb", "stars", "rainbow", "kitten").
Vary the subjects across scenes to match each line (e.g. scene 1 "boat", scene 2 "river", scene 3 "rubber duck", scene 4 "soap bubbles") instead of repeating the exact same noun for every scene.
NEVER use a material, color, or vague adjective alone (never "wooden", "ceramic", "plastic", "shiny", "tiny", "toy").
Do not add style words such as cartoon, pastel, shiny, cute, or friendly, and do not name the camera.
queries[0] is that scene's concrete subject (add a color only if the scene literally teaches that color).
queries[1] is the subject alone.
queries[2] is the subject plus the word illustration.
No people, no scary subjects, no text in the picture.` : `For each scene name the subject the picture must show, then write search queries.
The entity is a place, vehicle, machine, or part, such as "Baarle-Nassau", "Falkirk Wheel", "aircraft carrier", or "tailhook". Never a vague word like door, building, street, view, or scene.
The first two queries must include that entity. The third is a shorter fallback that still names the entity.
Never use camera words such as wide shot, close-up, angle, or view.
Documentary photograph or clip. No logos, no book pages, no diagrams unless the scene is about a map.`}
Scenes:
${rows.map((row) => {
    const scene = script.scenes[row.index];
    return `${row.index}. ${scene.narration || ''} | ${scene.visual || row.queries[0]}`;
  }).join('\n')}
Return ONE JSON object with every scene in the same array: {"scenes": [{"index": 0, "entity": "...", "queries": ["...", "...", "..."]}]}
`.trim();
}

// Mood and atmosphere words are not pictures. "dark abyss" filled a retry
// with unrelated clips and left a documentary scene with no approved still.
const VAGUE_SUBJECT = new Set([
  'abyss', 'dark', 'darkness', 'void', 'mystery', 'mysterious', 'atmosphere',
  'mood', 'depth', 'depths', 'silence', 'emptiness', 'shadow', 'shadows',
  'gloom', 'unknown', 'unseen', 'hidden', 'murky', 'obscure', 'blackness',
  'nothing', 'nowhere', 'feeling', 'sense', 'deep'
]);
const WEAK_SUBJECT = new Set([
  'found', 'later', 'years', 'year', 'after', 'before', 'first', 'last',
  'under', 'over', 'into', 'from', 'with', 'that', 'this', 'were', 'been',
  'have', 'will', 'about', 'their', 'there', 'where', 'when', 'then', 'than',
  'without', 'visit', 'could', 'would', 'should'
]);

function subjectWords(text) {
  const seen = [];
  for (const word of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 4 || VAGUE_SUBJECT.has(word) || WEAK_SUBJECT.has(word) || seen.includes(word)) continue;
    seen.push(word);
  }
  return seen;
}

export function pictureSubjectOk(entity) {
  return subjectWords(entity).length > 0;
}

// Keep a photographable retry subject. A mood word is replaced with a concrete
// name from the topic or the scene that already failed.
export function simplerPictureSubject({ entity = '', queries = [], topic = '', scene = {}, previous = '' } = {}) {
  if (pictureSubjectOk(entity)) {
    const cleaned = cleanEntity(entity);
    const list = (queries || []).map((query) => cleanQuery(query)).filter(Boolean);
    return { entity: cleaned, queries: list.length ? list : [cleaned] };
  }
  const words = [
    ...subjectWords(previous),
    ...subjectWords(topic),
    ...subjectWords(scene.visual),
    ...subjectWords(scene.narration)
  ];
  const chosen = words.slice(0, 2).join(' ') || words[0] || 'landscape';
  return { entity: chosen, queries: [chosen, words[0] || chosen, chosen] };
}

// A retry that drops the place ("golden sphere" instead of "Taipei 101") finds
// ornaments the picture check then refuses. Keep the earlier subject in the
// search so a real photo of the topic can still land.
export function anchoredRetrySearch({ entity = '', queries = [], previous = '', topic = '', subject = '' } = {}) {
  const cleaned = cleanEntity(entity) || cleanEntity(previous) || 'landscape';
  const place = cleanEntity(previous);
  const topicPlace = cleanEntity(subject);
  const list = [];
  const push = (value) => {
    const text = cleanQuery(value);
    if (text && !list.includes(text)) list.push(text);
  };
  if (place && place.toLowerCase() !== cleaned.toLowerCase()) push(place);
  if (topicPlace && !cleaned.toLowerCase().includes(topicPlace.toLowerCase())) {
    push(`${topicPlace} ${cleaned}`);
    push(topicPlace);
  }
  for (const query of queries || []) push(query);
  push(cleaned);
  const topicWords = subjectWords(topic).slice(0, 2).join(' ');
  if (topicWords) push(`${topicWords} ${cleaned}`);
  return { entity: cleaned, queries: list.slice(0, 4), categoryHint: place || topicPlace };
}

export function kidsRetrySearch(entity, previous = '') {
  const noun = kidsSubject(entity) || kidsSubject(previous) || cleanEntity(entity) || 'animal';
  const queries = kidsSearchQueries(noun, [noun, previous, entity]);
  const extra = [`${noun} photo`, noun].filter(Boolean);
  return {
    entity: noun,
    queries: [...new Set([...queries, ...extra])].slice(0, 4)
  };
}

export function samePictureSubject(left, right) {
  const a = distinctiveTokens(left).join(' ');
  const b = distinctiveTokens(right).join(' ');
  if (!a || !b) return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase();
  return a === b || a.includes(b) || b.includes(a);
}

// After a simpler retry and a deeper original search, a scene can still have
// no approved picture because both searches asked for the same hard subject
// ("international welcome sign", "official government stamp"). Pick a
// different photographable stand-in tied to the topic and the spoken line.
export function standInPictureSubject({
  entity = '',
  queries = [],
  topic = '',
  scene = {},
  previous = '',
  tried = [],
  subject = ''
} = {}) {
  const cleaned = cleanEntity(entity);
  const blocked = [...tried, previous].map((value) => String(value || '').toLowerCase()).filter(Boolean);
  const repeats = !cleaned
    || !pictureSubjectOk(cleaned)
    || blocked.some((value) => samePictureSubject(cleaned, value));
  if (cleaned && !repeats) {
    const list = (queries || []).map((query) => cleanQuery(query)).filter(Boolean);
    return { entity: cleaned, queries: list.length ? list : [cleaned] };
  }
  const unused = [
    ...subjectWords(topic),
    ...subjectWords(scene.narration),
    ...subjectWords(scene.visual),
    ...subjectWords(subject)
  ].filter((word, index, all) => all.indexOf(word) === index && !blocked.some((value) => value.includes(word)));
  const chosen = unused.slice(0, 2).join(' ') || unused[0] || subjectWords(topic).slice(0, 2).join(' ') || 'landscape';
  return { entity: chosen, queries: [chosen, unused[0] || chosen, chosen] };
}

// For scenes where nothing found was good enough. The first subject was often
// too specific for a free photo site.
function retryPrompt(rows, script, kids, topic = '') {
  return `
No usable picture was found for these scenes. Choose a simpler physical subject for each: ${kids
    ? 'one concrete, easy-to-draw animal or everyday object a toddler knows in 1-2 nouns (e.g. "mouse", "cheese", "kitchen", "cat", "boat", "star", "bowl", "spoon" — NEVER materials or adjectives like "wooden", "ceramic", "plastic", or "tiny").'
    : 'a well-known, concrete thing in 1-2 everyday words that free photo sites are sure to have (e.g. "compass", "telescope", "old map", "submersible", "iceberg", "notebook" — never 3-4 word adjective phrases like "vintage brass magnetic compass"). Prefer the place, building, material, or object over technical or tiny details. Never pick a mood, atmosphere, or abstract idea such as darkness, abyss, mystery, or silence.'}${topic && !kids ? ` The video is about "${topic}". Keep each subject tied to that topic.` : ''}
Write three short 1-3 word search queries for it. Each one must include the subject. No camera words.
If the subject already tried is already short, pick a different related object that photo sites are sure to have.
Scenes:
${rows.map((row) => `${row.index}. ${script.scenes[row.index].narration || script.scenes[row.index].visual || ''} | already tried: ${row.entity}`).join('\n')}
Return ONE JSON object: {"scenes": [{"index": 0, "entity": "...", "queries": ["...", "...", "..."]}]}
`.trim();
}

function standInPrompt(rows, script, kids, topic = '') {
  return `
These scenes still have no approved picture after a simpler search and a deeper search of the original subject. The subjects already tried were too narrow, abstract, or hard to photograph.
Choose a DIFFERENT photographable subject for each scene: ${kids
    ? 'one concrete animal or everyday object a toddler knows, different from the subjects already tried.'
    : 'a real object, place, vehicle, or everyday scene that belongs with the spoken line and is easy to find on free photo sites. Prefer a well-known object from the video topic over a sign, stamp, document, map, logo, or abstract phrase.'}${topic && !kids ? ` The video is about "${topic}". Keep each subject tied to that topic.` : ''}
Do not repeat a subject already tried. Never pick a mood, atmosphere, or abstract idea.
Write three short 1-3 word search queries for it. Each one must include the new subject. No camera words.
Scenes:
${rows.map((row) => `${row.index}. ${script.scenes[row.index].narration || script.scenes[row.index].visual || ''} | already tried: ${(row.tried || [row.entity]).join('; ')}`).join('\n')}
Return ONE JSON object: {"scenes": [{"index": 0, "entity": "...", "queries": ["...", "...", "..."]}]}
`.trim();
}

export const KEYWORD_BATCH = 18;

// Ask in batches (a 54-scene reply does not fit one answer), then ask once
// more for whatever is still missing.
async function askKeywords(local, script, kids, complete, prompt = keywordPrompt, topic = '') {
  const found = new Map();
  for (let round = 0; round < 2; round++) {
    const missing = local.filter((row) => !found.has(row.index));
    for (let i = 0; i < missing.length; i += KEYWORD_BATCH) {
      const rows = missing.slice(i, i + KEYWORD_BATCH);
      const asked = new Set(rows.map((row) => row.index));
      let answers = [];
      try {
        const out = await complete(prompt(rows, script, kids, topic), {
          maxTokens: 1600,
          mock: () => ({ scenes: rows })
        });
        answers = Array.isArray(out?.scenes) ? out.scenes : [];
      } catch (error) {
        answers = salvageKeywordRows(error.raw);
        console.warn(`[stock] keyword reply unusable (${error.message}) - kept ${answers.length} of ${rows.length} scenes`);
        if (error.credit) return found;
      }
      for (const row of answers) {
        const index = Number(row?.index);
        if (asked.has(index) && cleanEntity(row.entity) && Array.isArray(row.queries)) found.set(index, row);
      }
    }
    if (found.size === local.length) break;
  }
  return found;
}

export async function stockQueries(channel, script, plan, { complete = completeJSON, mock = MOCK, topic = '' } = {}) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const subject = kids ? '' : mainSubject(script);
  const local = plan.scenes.map((item) => ({ index: item.index, ...sceneTerms(script.scenes[item.index], kids, subject, topic) }));
  if (mock) return local;
  setUsageStage('keywords');
  const found = await askKeywords(local, script, kids, complete);
  const missed = local.filter((row) => !found.has(row.index)).length;
  if (missed) console.warn(`[stock] no search terms from the model for ${missed} of ${local.length} scenes - using scene words`);
  return local.map((row) => {
    const source = found.get(row.index) || {};
    const rawEntity = cleanEntity(source.entity) || row.entity;
    if (kids) {
      const entity = kidsRetrySubject(rawEntity, topic, row.entity);
      return { index: row.index, entity, queries: kidsSearchQueries(entity, source.queries || row.queries) };
    }
    const queries = anchorQueries(rawEntity, (source.queries || row.queries).map((query) => cleanQuery(query, { kids })), kids);
    return { index: row.index, entity: rawEntity, queries };
  });
}

async function titleCard(label, { width, height, seed = 1 }) {
  const hue = (seed * 47) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${hue},65%,42%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},55%,22%)"/>
    </linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <circle cx="${width * (0.25 + (seed % 5) * 0.12)}" cy="${height * (0.22 + (seed % 3) * 0.18)}" r="${Math.min(width, height) * (0.12 + (seed % 4) * 0.03)}" fill="rgba(255,255,255,0.2)"/>
    <rect x="${width * 0.08}" y="${height * (0.55 + (seed % 3) * 0.05)}" width="${width * 0.35}" height="${height * 0.08}" rx="20" fill="rgba(255,255,255,0.12)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

async function download(url, fetchImpl) {
  return withRetry(async () => {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': STOCK_USER_AGENT },
      signal: AbortSignal.timeout(60_000)
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.retryable = res.status === 429 || res.status >= 500;
      throw error;
    }
    return Buffer.from(await res.arrayBuffer());
  }, { attempts: 3, label: 'stock download' });
}

export async function generateFreeVisuals(channel, script, workDir, plan, { fetchImpl = fetch, complete = completeJSON, topic = '' } = {}) {
  const kids = Boolean(channel.madeForKids || channel.contentStyle === 'babyLearning');
  const vertical = channel.format === 'short';
  const size = vertical ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const providers = {};
  const sources = [];
  const sceneLog = [];
  const used = new Set();
  const queries = (MOCK && process.env.STOCK_FIXTURE !== '1')
    ? plan.scenes.map((item) => {
      const scene = script.scenes[item.index];
      const list = fallbackQueries(scene, kids);
      return { index: item.index, entity: entityFromScene(scene) || list[0], queries: list };
    })
    : await stockQueries(channel, script, plan, { complete, topic });
  const queryFor = new Map(queries.map((row) => {
    const entity = row.entity || row.queries?.[0] || '';
    return [row.index, { entity, queries: anchorQueries(entity, row.queries || [], kids) }];
  }));
  let clips = 0;
  const accepted = [];
  const GENTLE_CAMERAS = ['push-in', 'pan-right', 'pan-left', 'pull-out', 'tilt-up'];
  const suffixes = ['close up', 'wide shot', 'detail'];
  const categoryCache = new Map();

  async function categoryFor(entity) {
    if (kids || !entity || MOCK) return '';
    if (categoryCache.has(entity)) return categoryCache.get(entity);
    const category = await commonsCategoryFor(entity, fetchImpl);
    categoryCache.set(entity, category);
    if (category) console.log(`[stock] commons category for "${entity}": Category:${category}`);
    return category;
  }

  async function motionCard(sceneIndex, shotIndex) {
    const seed = sceneIndex * 17 + shotIndex * 3 + 1;
    const buffer = await titleCard('', { ...size, seed });
    const file = path.join(workDir, `card-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, buffer);
    providers.card = (providers.card || 0) + 1;
    sources.push({ provider: 'card', id: `${sceneIndex}-${shotIndex}`, kind: 'image', license: '' });
    return { image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85, real: false, relevant: false, score: 0, reason: 'no relevant image' };
  }

  async function fixtureStill(sceneIndex, shotIndex, query) {
    const seed = sceneIndex * 19 + shotIndex * 5 + 4;
    const file = path.join(workDir, `fixture-${sceneIndex}-${shotIndex}.jpg`);
    await writeFile(file, await titleCard('', { ...size, seed }));
    providers.fixture = (providers.fixture || 0) + 1;
    const source = {
      provider: 'fixture', kind: 'image', id: `fixture-${sceneIndex}-${shotIndex}`,
      license: 'CC0', query, user: '', pageUrl: ''
    };
    sources.push(source);
    return {
      image: file, camera: GENTLE_CAMERAS[seed % GENTLE_CAMERAS.length], pace: 0.85,
      real: true, relevant: true, score: 1, reason: 'fixture', source
    };
  }

  // Downloads a candidate once. Clips are cut to the length a shot can use.
  const files = new Map();
  function fetchHit(hit) {
    const key = `${hit.provider}:${hit.id}`;
    if (!files.has(key)) files.set(key, loadHit(hit, path.join(workDir, `pick-${files.size}`)));
    return files.get(key);
  }

  async function loadHit(hit, base) {
    const buffer = await download(hit.url, fetchImpl);
    if (hit.kind !== 'video') {
      try {
        const img = sharp(buffer);
        const meta = await img.metadata();
        if (meta.hasAlpha) {
          await img.flatten({ background: kids ? '#dff3ff' : '#f4f1ea' }).jpeg({ quality: 92 }).toFile(`${base}.jpg`);
          return { image: `${base}.jpg` };
        }
      } catch {
        // Keep raw bytes in unit tests with placeholder payloads.
      }
      await writeFile(`${base}.jpg`, buffer);
      return { image: `${base}.jpg` };
    }
    await writeFile(`${base}-src.mp4`, buffer);
    await ffmpeg(['-i', `${base}-src.mp4`, '-t', '6', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', `${base}.mp4`]);
    await rm(`${base}-src.mp4`, { force: true });
    const duration = await probeDuration(`${base}.mp4`);
    if (duration < 0.4) throw new Error('clip too short');
    return { clip: { path: `${base}.mp4`, duration: Math.min(duration, SHOT_MAX) } };
  }

  // What the viewer would see: the same centre crop as the render, small. A
  // clip becomes three moments side by side.
  async function preview(hit) {
    const { image, clip } = await fetchHit(hit);
    const [w, h] = vertical ? [288, 512] : [512, 288];
    if (image) return sharp(image).resize(w, h, { fit: 'cover' }).jpeg({ quality: 70 }).toBuffer();
    const out = `${clip.path}.jpg`;
    await ffmpeg(['-i', clip.path, '-vf', `fps=${(3 / clip.duration).toFixed(3)},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},tile=3x1`, '-frames:v', '1', out]);
    return readFile(out);
  }

  function recordHit(item, shotIndex, hit, { visual, isClip }) {
    if (isClip) clips += 1;
    used.add(`${hit.provider}:${hit.id}`);
    providers[hit.provider] = (providers[hit.provider] || 0) + 1;
    sources.push({
      provider: hit.provider, id: hit.id, kind: hit.kind, user: hit.user || '',
      pageUrl: hit.pageUrl || '', query: hit.query, license: hit.license || ''
    });
    console.log(`[stock] scene ${item.index} shot ${shotIndex}: ${hit.provider} ${hit.kind} ${hit.id} "${hit.query}" score ${Number(hit.score).toFixed(2)} (${hit.reason})`);
    return { ...visual, real: true, relevant: true, score: hit.score, reason: hit.reason };
  }

  const searching = process.env.STOCK_FIXTURE !== '1' && !MOCK;
  const blocks = plan.scenes.map((item) => {
    const scene = script.scenes[item.index];
    const seconds = scene.speechDuration
      ? scene.speechDuration + (item.pauseSeconds ?? 0.3)
      : (scene.duration || 4);
    const groups = planShots(scene.narration || scene.caption || '', seconds)
      .map(({ duration }, shot) => ({ shot, duration, candidates: [], hit: null }));
    return { item, scene, meta: queryFor.get(item.index), groups };
  });

  // Scenes about one place ask the same searches. Each shot sets its best hit
  // aside so the next one looks further down the results, not at the same clip.
  const reserved = new Set();
  const taken = new Set();

  const judged = new Set();

  async function findPictures(list, { deep = false } = {}) {
    const rows = [];
    const skip = deep ? new Set([...reserved, ...judged]) : reserved;
    for (const block of list) {
      const { item, scene, meta, groups } = block;
      const category = (meta.categoryHint ? await categoryFor(meta.categoryHint) : '') || await categoryFor(meta.entity);
      // Multi-shot scenes search once first; extra shots share those candidates
      // unless too few were returned, avoiding 2-3x redundant API bursts.
      const rowFor = new Map();
      const shotLimit = deep
        ? Math.max(8, groups.length * 4)
        : Math.max(CANDIDATES_PER_SHOT, groups.length * 3);
      const shared = await searchForShot({
        queries: meta.queries,
        entity: meta.entity,
        category,
        kids,
        vertical,
        fetchImpl,
        used: skip,
        limit: shotLimit,
        deep
      });
      for (const group of groups) {
        const extra = group.shot ? [`${meta.entity} ${suffixes[group.shot % suffixes.length]}`.trim()] : [];
        group.candidates = group.shot === 0 || shared.length >= groups.length * 2
          ? shared.map((candidate) => ({ ...candidate }))
          : await searchForShot({
            queries: [...meta.queries, ...extra],
            entity: meta.entity,
            category,
            kids,
            vertical,
            fetchImpl,
            used: skip,
            limit: deep ? 8 : CANDIDATES_PER_SHOT,
            deep
          });
        const unused = group.candidates.find((candidate) => !reserved.has(`${candidate.provider}:${candidate.id}`));
        if (unused) reserved.add(`${unused.provider}:${unused.id}`);
        for (const candidate of group.candidates) {
          const key = `${candidate.provider}:${candidate.id}`;
          judged.add(key);
          if (!rowFor.has(key)) {
            rowFor.set(key, rows.length);
            rows.push({ id: rows.length, scene: item.index, line: scene.narration || scene.caption || scene.visual || '', entity: meta.entity, candidate });
          }
          candidate.row = rowFor.get(key);
        }
      }
    }
    const worded = await judgeRelevance(rows, { topic, complete });
    const looks = rows.filter((row) => worded.has(row.id));
    await mapLimit(looks, 4, async (row) => {
      try {
        row.jpeg = await preview(row.candidate);
      } catch (error) {
        console.warn(`[stock] ${row.candidate.provider} ${row.candidate.id} could not be opened (${error.message.slice(0, 120)})`);
      }
    });
    const approved = await judgeLooks(looks.filter((row) => row.jpeg), { topic, complete });
    console.log(`[stock] ${rows.length} pictures found, ${worded.size} kept by description, ${approved.size} kept after looking at them`);
    for (const { groups } of list) {
      for (const group of groups) {
        for (const candidate of group.candidates) {
          candidate.approved = approved.has(candidate.row);
          candidate.reason = 'approved by the model';
        }
      }
      for (const [shot, hit] of chooseRelevant(groups, taken)) {
        groups.find((group) => group.shot === shot).hit = hit;
        taken.add(`${hit.provider}:${hit.id}`);
      }
    }
  }

  if (searching) {
    await findPictures(blocks);
    const empty = blocks.filter((block) => block.groups.every((group) => !group.hit));
    if (empty.length) {
      console.log(`[stock] no approved picture for ${empty.length} scenes - trying a simpler subject`);
      setUsageStage('keywords');
      const found = await askKeywords(empty.map(({ item, meta }) => ({ index: item.index, ...meta })), script, kids, complete, retryPrompt, topic);
      const retry = [];
      for (const block of empty) {
        const row = found.get(block.item.index);
        const previous = block.meta.entity;
        block.previous = previous;
        if (kids) {
          const proposed = row ? cleanEntity(row.entity) : '';
          const entity = kidsRetrySubject(proposed || previous, topic, `${block.scene.visual || ''} ${block.scene.narration || ''} ${previous}`);
          const retrySearch = kidsRetrySearch(entity || previous, previous);
          // A concrete subject such as "flower" can fail on the first four
          // clips and still have a real photo further down the results.
          block.tried = [previous, entity].filter(Boolean);
          block.meta = { ...retrySearch, categoryHint: previous };
          retry.push(block);
          continue;
        }
        const picked = simplerPictureSubject({
          entity: row?.entity || '',
          queries: row?.queries || [],
          topic,
          scene: block.scene,
          previous
        });
        if (!row || picked.entity !== cleanEntity(row.entity)) {
          console.log(`[stock] retry subject "${row?.entity || previous}" is not a picture - searching "${picked.entity}" instead`);
        }
        const simplerTokens = distinctiveTokens(picked.entity);
        const previousText = String(previous || '').toLowerCase();
        const pickedText = String(picked.entity || '').toLowerCase();
        const topicNames = [...String(topic || '').matchAll(/\b[A-Z][a-z]{3,}/g)].map((match) => match[0].toLowerCase());
        const narrower = simplerTokens.length > 0 && simplerTokens.every((token) => previousText.includes(token));
        const droppedPlace = topicNames.some((name) => previousText.includes(name) && !pickedText.includes(name));
        const anchored = anchoredRetrySearch({
          // A narrower retry such as "golden sphere" still has to match the
          // original place, or Taipei 101 damper photos never reach the model.
          // A genuinely different subject, such as Pantheon, replaces it.
          entity: narrower || droppedPlace ? previous : picked.entity,
          queries: [picked.entity, ...anchorQueries(picked.entity, picked.queries.map((query) => cleanQuery(query)), false)],
          previous,
          topic,
          subject: mainSubject(script) || topicNames.find((name) => previousText.includes(name)) || ''
        });
        block.tried = [previous, picked.entity].filter(Boolean);
        block.meta = anchored;
        retry.push(block);
      }
      if (retry.length) await findPictures(retry, { deep: true });
      const stillEmpty = blocks.filter((block) => block.groups.every((group) => !group.hit));
      if (stillEmpty.length) {
        console.log(`[stock] no approved picture for ${stillEmpty.length} scenes after the simpler subject - searching the original subject again`);
        for (const block of stillEmpty) {
          const previous = block.previous || block.meta.entity;
          block.tried = [...new Set([...(block.tried || []), previous, block.meta.entity].filter(Boolean))];
          if (kids) {
            block.meta = { ...kidsRetrySearch(previous, previous), categoryHint: previous };
          } else {
            block.meta = anchoredRetrySearch({
              entity: previous,
              queries: [previous, mainSubject(script), topic].filter(Boolean),
              previous,
              topic,
              subject: mainSubject(script)
            });
          }
        }
        await findPictures(stillEmpty, { deep: true });
      }
      const stillMissing = blocks.filter((block) => block.groups.every((group) => !group.hit));
      if (stillMissing.length) {
        console.log(`[stock] no approved picture for ${stillMissing.length} scenes after retrying the original subject - searching a photographable stand-in`);
        setUsageStage('keywords');
        const found = await askKeywords(
          stillMissing.map(({ item, meta, tried }) => ({ index: item.index, ...meta, tried })),
          script,
          kids,
          complete,
          standInPrompt,
          topic
        );
        for (const block of stillMissing) {
          const row = found.get(block.item.index);
          const previous = block.previous || block.meta.entity;
          const tried = [...new Set([...(block.tried || []), previous, block.meta.entity].filter(Boolean))];
          block.tried = tried;
          if (kids) {
            const proposed = row ? cleanEntity(row.entity) : '';
            const fallback = standInPictureSubject({
              entity: proposed,
              queries: row?.queries || [],
              topic,
              scene: block.scene,
              previous,
              tried,
              subject: topic
            });
            const entity = kidsRetrySubject(fallback.entity || proposed || previous, topic, `${block.scene.visual || ''} ${block.scene.narration || ''} ${previous}`);
            block.meta = { ...kidsRetrySearch(entity || fallback.entity || previous, previous), categoryHint: entity || previous };
            continue;
          }
          const picked = standInPictureSubject({
            entity: row?.entity || '',
            queries: row?.queries || [],
            topic,
            scene: block.scene,
            previous,
            tried,
            subject: mainSubject(script)
          });
          if (!row || picked.entity !== cleanEntity(row.entity)) {
            console.log(`[stock] stand-in "${row?.entity || previous}" repeats a failed subject - searching "${picked.entity}" instead`);
          }
          block.meta = anchoredRetrySearch({
            entity: picked.entity,
            queries: [picked.entity, ...anchorQueries(picked.entity, picked.queries.map((query) => cleanQuery(query)), false)],
            previous: picked.entity,
            topic,
            subject: mainSubject(script)
          });
        }
        await findPictures(stillMissing, { deep: true });
      }
    }
  }
  for (const block of blocks) {
    const { item, scene, meta, groups } = block;
    const shots = [];
    for (const group of groups) {
      let visual = null;
      if (process.env.STOCK_FIXTURE === '1') {
        visual = await fixtureStill(item.index, group.shot, meta.queries[0]);
      } else if (group.hit) {
        // Already downloaded: the model looked at it.
        const file = await fetchHit(group.hit);
        const camera = file.clip ? 'push-in' : GENTLE_CAMERAS[(item.index + group.shot) % GENTLE_CAMERAS.length];
        visual = recordHit(item, group.shot, group.hit, { visual: { ...file, camera, pace: 0.85 }, isClip: Boolean(file.clip) });
        accepted.push({
          ...group.hit,
          scene: item.index,
          entity: meta.entity,
          image: visual.image,
          clip: visual.clip,
          camera: visual.camera,
          pace: visual.pace,
          score: visual.score
        });
      }
      if (!visual) {
        const prior = reusablePicture(item.index, meta.entity, accepted, kids);
        if (prior) {
          providers[prior.provider] = (providers[prior.provider] || 0) + 1;
          sources.push({
            provider: prior.provider, id: prior.id, kind: prior.kind || 'image', user: prior.user || '',
            pageUrl: prior.pageUrl || '', query: prior.query || '', license: prior.license || ''
          });
          visual = {
            image: prior.image,
            clip: prior.clip,
            camera: GENTLE_CAMERAS[(item.index + group.shot) % GENTLE_CAMERAS.length],
            pace: prior.pace || 0.85,
            real: true,
            relevant: true,
            score: prior.score || 1,
            reason: 'reused approved picture'
          };
          console.log(`[stock] scene ${item.index} shot ${group.shot}: reused ${prior.provider} ${prior.id} for "${meta.entity}"`);
        }
      }
      // Better to look at than a blank card, but the gate still counts it as a miss.
      if (!visual && accepted.length) {
        const prior = accepted[(item.index + group.shot) % accepted.length];
        visual = { image: prior.image, clip: prior.clip, camera: 'pull-out', pace: 0.85, real: false, relevant: false, score: 0, reason: 'nothing fit, repeated another scene' };
      }
      if (!visual) visual = await motionCard(item.index, group.shot);
      sceneLog.push({
        scene: item.index,
        shot: group.shot,
        provider: visual.relevant ? (sources.at(-1)?.provider || 'real') : 'card',
        query: meta.queries[0] || '',
        score: visual.score,
        reason: visual.reason,
        real: Boolean(visual.relevant)
      });
      console.log(JSON.stringify({
        event: 'imagery',
        scene: item.index,
        shot: group.shot,
        provider: sceneLog.at(-1).provider,
        query: sceneLog.at(-1).query,
        score: visual.score,
        reason: visual.reason,
        real: sceneLog.at(-1).real
      }));
      shots.push({
        ...visual,
        duration: group.duration,
        transition: group.shot === 0 ? (item.transition || 'cut') : 'fade',
        transitionSeconds: group.shot === 0 ? (item.transitionSeconds || 0) : 0.2
      });
    }
    scene.shots = shots;
    scene.relevant = shots.some((shot) => shot.relevant);
    scene.imagery = scene.relevant ? 'real' : 'card';
    scene.image = shots.find((shot) => shot.image)?.image || shots[0].image;
    if (!scene.image && shots[0].clip) {
      scene.image = path.join(workDir, `scene-${String(item.index).padStart(3, '0')}-poster.jpg`);
      // The thumbnail is drawn on this, so it has to be the clip, not a card.
      await ffmpeg(['-ss', (shots[0].clip.duration / 2).toFixed(2), '-i', shots[0].clip.path, '-frames:v', '1', '-q:v', '2', scene.image]);
    }
  }
  const cardScenes = plan.scenes.filter((item) => script.scenes[item.index].imagery !== 'real').length;
  if (cardScenes > 2) {
    console.warn(`[stock] WARNING: ${cardScenes} scenes used a generated card. Cards are a last resort; the job summary lists the source of every scene.`);
  }
  return { providers, count: plan.scenes.length, clips, sources, sceneLog };
}
