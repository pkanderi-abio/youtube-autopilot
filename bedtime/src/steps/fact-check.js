import { reviewStory } from '../lib/bedtime.js';
// Fact-check the script, title, and description before any voice or stills
// are spent. Each scene is settled on its own: one that passes a check stays
// passed, and only the scenes that were edited are checked again. (Re-judging
// the whole script each round never converged on a 50-scene documentary: the
// model found something new to doubt every time.)
//
// A scene still disputed at the last check is cut, so nothing disputed ships.
// The run aborts when a cut can't fix it: the title, the description, the
// opening scene, or too little script left.
//
// Batches are large because the free tier caps requests per day.
import { limitsFor } from './2-script.js';
import { completeJSON } from '../lib/llm.js';

export const BATCH_SCENES = 28;
export const MAX_CHECKS = 3;
// A long script may lose this share of its word floor to cut scenes.
const LONG_CUT_FLOOR = 0.85;

const TITLED_NAME = /\b(?:Dr|Prof|Professor|Doctor)\.?\s+((?:\p{Lu}[\p{L}'’-]+)(?:\s+\p{Lu}[\p{L}'’-]+){0,2})/gu;

// Visuals drive the photo search, so an invented expert left in one puts a
// real stranger with that name on screen. Any "Dr."/"Prof." the narration does
// not mention becomes "a researcher" in every visual, with or without the title.
export function scrubVisualNames(channel, script) {
  if (channel.contentStyle === 'babyLearning') return [];
  const spoken = script.scenes.map((s) => s.narration || '').join(' ');
  const text = [script.visualBible || '', ...script.scenes.map((s) => s.visual || '')].join('\n');
  const names = [...new Set([...text.matchAll(TITLED_NAME)].map((m) => m[1]))]
    .filter((name) => !spoken.includes(name.split(/\s+/).at(-1)))
    .sort((a, b) => b.length - a.length);
  const clean = (value) => names.reduce((out, name) => (
    out.replace(new RegExp(`(?:\\b(?:Dr|Prof|Professor|Doctor)\\.?\\s+)?${name.replace(/\s+/g, '\\s+')}(?![\\p{L}])`, 'gu'), 'a researcher')
  ), value);
  if (names.length) {
    if (script.visualBible) script.visualBible = clean(script.visualBible);
    script.scenes.forEach((scene) => { if (scene.visual) scene.visual = clean(scene.visual); });
    console.warn(`[fact] removed people the narration never names from the visuals: ${names.join(', ')}`);
  }
  return names;
}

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

export function factBatches(indices, size = BATCH_SCENES) {
  const n = Math.max(1, Math.ceil(indices.length / size));
  return Array.from({ length: n }, (_, i) => indices.slice(
    Math.floor((i * indices.length) / n), Math.floor(((i + 1) * indices.length) / n)
  ));
}

const toIndex = (value) => (/^\d+$/.test(String(value ?? '')) ? Number(value) : null);

// "Scene 6: ...", "scenes 41, 42, and 46" -> [6], [41, 42, 46]
function sceneNumbers(text) {
  return [...String(text).matchAll(/\bscenes?\s+(\d+(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)\d+)*)/gi)]
    .flatMap((m) => m[1].match(/\d+/g).map(Number));
}

const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const numbersIn = (text) => (flat(text).match(/\d[\d.,]*\d|\d/g) || []).sort().join(' ');

// The model often returns a title or description without naming a problem in
// it. The same text back is no change. New wording is used and re-checked,
// except at the last check, where only a changed number still counts as a
// dispute: that is a silent correction, not a rewording.
function metaEdits(result, seo, last) {
  const fix = {};
  for (const key of ['title', 'description']) {
    const next = flat(result?.[key]);
    if (!next || next === flat(seo[key])) continue;
    if (last && numbersIn(next) === numbersIn(seo[key])) continue;
    fix[key] = result[key];
  }
  return fix;
}

// Which of the checked parts does this reply dispute? A complaint that can't
// be placed keeps the whole batch open rather than being ignored.
export function readVerdict(result, { indices, meta }, seo = {}, last = false) {
  if (result?.ok === true) return { scenes: new Set(), meta: false, problems: [], fix: {} };
  const asked = new Set(indices);
  const disputed = new Set();
  let metaDisputed = false;
  let unplaced = false;
  const problems = [];

  const fixes = (Array.isArray(result?.scenes) ? result.scenes : [])
    .map((scene) => ({ ...scene, index: toIndex(scene?.index) }))
    .filter((scene) => scene.index != null && asked.has(scene.index));
  fixes.forEach((scene) => disputed.add(scene.index));

  for (const item of Array.isArray(result?.problems) ? result.problems : []) {
    const text = typeof item === 'string' ? item : String(item?.problem || '');
    const where = typeof item === 'string' ? null : item?.scene;
    const placed = (toIndex(where) != null ? [toIndex(where)] : sceneNumbers(text)).filter((i) => asked.has(i));
    const aboutMeta = meta && /\b(title|description)\b/i.test(toIndex(where) != null ? '' : `${where ?? ''} ${text}`);
    placed.forEach((i) => disputed.add(i));
    if (!placed.length && aboutMeta) metaDisputed = true;
    if (!placed.length && !aboutMeta) unplaced = true;
    problems.push(toIndex(where) != null ? `Scene ${where}: ${text}` : text);
  }

  const edits = meta ? metaEdits(result, seo, last) : {};
  const fix = { scenes: fixes, ...edits };
  if (edits.title || edits.description) metaDisputed = true;
  const onlyMeta = meta && !problems.length && (result?.title || result?.description);
  if (unplaced || (!disputed.size && !metaDisputed && !onlyMeta)) {
    indices.forEach((i) => disputed.add(i));
    metaDisputed = meta;
  }
  return { scenes: disputed, meta: metaDisputed, problems, fix };
}

function prompt(channel, script, seo, { indices, meta }, knownFact) {
  const total = script.scenes.length;
  const scenes = indices.map((i) => {
    const s = script.scenes[i];
    return `${i}. ${s.narration || s.caption || ''} | visual: ${s.visual || ''}`;
  }).join('\n');
  const shape = [
    indices.includes(0) ? 'Scene 0 opens with a concrete claim. Use a number only if it is well established; a true line without a number beats a doubtful one with it.' : '',
    indices.includes(total - 1) ? `Scene ${total - 1} closes on a factual conclusion, not a subscribe or like ask.` : ''
  ].filter(Boolean).join(' ');
  const style = channel.contentStyle === 'babyLearning'
    ? 'Toddler video: public-domain lyrics only, nothing scary, and the mini-lesson must match the title.'
    : shape && `Facts channel: ${shape}`;
  return `Fact-check ${indices.length === total ? 'this' : `${indices.length} of the ${total} scenes from this`} ${channel.format} video for "${channel.name}" before it is produced.
Niche: ${channel.niche}
${knownFact ? `Verified by the channel owner (treat as true, never "correct" it): ${knownFact}\n` : ''}
Title: ${seo.title}
${meta ? `Description: ${seo.description}\n` : ''}Scenes:
${scenes || '(none)'}

Rules:
- Every number, place, and mechanism must be something you are confident is true.
- Do not attach a fact to a country, city, or person it is not about. Name the real place or delete the place.
- People, quotes, studies, and institutions must be real. Replace an invented one with a general phrase ("researchers") or delete it.
- Flag only statements that are false, invented, or too specific to support. Do not flag wording, style, missing citations, general statements, or a claim that is already hedged. If a statement is acceptable, do not list it.
- Fix a doubtful claim by deleting the specific or stating it generally. Never swap in a new number, name, date, or study. Keep the rest of the scene and roughly its length.
${style ? `- ${style}\n` : ''}- If everything checks out, return {"ok": true}.
- If something is wrong, return {"ok": false, "problems": [{"scene": <scene number${meta ? ', or "title" or "description"' : ''}>, "problem": "..."}], ${meta ? '"title": "...", "description": "...", ' : ''}"scenes": [{"index": <scene number>, "narration": "...", "visual": "..."}]}. One problem entry per scene. Fix EVERY problem you list. List ONLY the scenes you changed.${meta ? ' Return title or description only if you listed a problem with it.' : ''}

Return JSON only.`;
}

const wordCount = (scenes) => scenes.map((s) => s.narration || '').join(' ').split(/\s+/).filter(Boolean).length;

// Remove scenes that are still disputed, or say why that isn't possible.
function cutScenes(channel, script, disputed) {
  if (script.sung) return 'a sing-along can not lose scenes';
  if (disputed.has(0)) return 'the opening scene is disputed';
  const kept = script.scenes.filter((_, i) => !disputed.has(i));
  const floor = Math.ceil(limitsFor(channel, channel.format).minWords * (channel.format === 'long' ? LONG_CUT_FLOOR : 1));
  if (wordCount(kept) < floor) return `cutting ${disputed.size} scenes leaves ${wordCount(kept)}/${floor} words`;
  script.scenes = kept;
  script.narration = kept.map((s) => s.narration).filter(Boolean).join(' ');
  return '';
}

export async function factCheckPackage(channel, script, seo, { knownFact = '', complete = completeJSON } = {}) {
  if (channel.contentStyle === 'bedtime') return reviewStory(script, seo, complete);
  let open = script.scenes.map((_, i) => i);
  let metaOpen = true;
  let problems = [];
  for (let check = 1; check <= MAX_CHECKS; check++) {
    const nextOpen = new Set();
    let nextMeta = false;
    problems = [];
    for (const [n, indices] of factBatches(open).entries()) {
      const part = { indices, meta: metaOpen && n === 0 };
      const verdict = readVerdict(await complete(prompt(channel, script, seo, part, knownFact), {
        maxTokens: 2200,
        mock: () => ({ ok: true })
      }), part, seo, check === MAX_CHECKS);
      verdict.scenes.forEach((i) => nextOpen.add(i));
      nextMeta = nextMeta || verdict.meta;
      problems.push(...verdict.problems);
      // The last check's edits would never be verified, so they are not used.
      if (check < MAX_CHECKS) applyFactFix(script, seo, verdict.fix);
    }
    open = [...nextOpen].sort((a, b) => a - b);
    metaOpen = nextMeta;
    if (!open.length && !metaOpen) {
      scrubVisualNames(channel, script);
      console.log('[fact] passed');
      return { script, seo, ok: true };
    }
    console.warn(`[fact] check ${check}/${MAX_CHECKS}: ${open.length} scenes${metaOpen ? ' and the title/description' : ''} disputed${check < MAX_CHECKS ? ', corrected and re-checking those' : ''}: ${problems.join('; ') || 'no reason given'}`);
  }
  const blocked = metaOpen ? 'the title or description is disputed' : cutScenes(channel, script, new Set(open));
  if (blocked) {
    throw new Error(`[fact] still failed the fact check after ${MAX_CHECKS} checks (${blocked}): ${problems.join('; ')}`);
  }
  console.warn(`[fact] cut ${open.length} disputed scenes (${open.join(', ')}); ${script.scenes.length} scenes, ${wordCount(script.scenes)} words left`);
  scrubVisualNames(channel, script);
  console.log('[fact] passed');
  return { script, seo, ok: true };
}
