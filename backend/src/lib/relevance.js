// Decide whether a stock hit is actually about the scene. Scans and
// off-topic photos are rejected before a scene can count as real imagery.
// The model check is text only: title, description, and categories.

import { completeJSON, MOCK, parseJsonLoose } from './llm.js';

export const RELEVANCE_THRESHOLD = 0.5;

const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'for', 'with', 'near', 'from', 'into', 'over', 'that', 'this']);

const ALLOWED_MIME = /^(image\/(jpeg|jpg|png|webp)|video\/(webm|ogg|mp4)|application\/ogg)$/i;

export function distinctiveTokens(entity) {
  return String(entity || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 4 && !STOP.has(word));
}

export function cleanEntity(text) {
  return String(text || '').replace(/[^a-zA-Z0-9 \-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export function anchorQueries(entity, queries, kids = false) {
  const name = cleanEntity(entity);
  const lead = name.toLowerCase().split(/[^a-z0-9]+/).find((word) => word.length >= 4) || '';
  const cleaned = (queries || []).map((query) => String(query || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const anchored = cleaned.map((query, index) => {
    if (!lead || index > 1) return query;
    if (query.toLowerCase().includes(lead)) return query;
    return `${name} ${query}`.trim();
  });
  const fallback = name || cleaned[0] || '';
  return [...new Set([anchored[0] || fallback, anchored[1] || fallback, anchored[2] || cleaned.at(-1) || fallback].filter(Boolean))].slice(0, 3);
}

export function reasonableAspect(width, height) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return false;
  const ratio = w / h;
  // Deck and aerial photos are often wider than 2.8:1. A 10:1 strip is still a scan.
  return ratio >= 0.35 && ratio <= 4;
}

const EQUIPMENT_PARTS = new Set(['hook', 'cable', 'gear', 'deck', 'ship', 'boat', 'craft', 'plane', 'wheel', 'lock', 'gate', 'line', 'wire', 'yard', 'port', 'bridge', 'house', 'mill', 'engine', 'motor']);
const WORD_ALIASES = {
  arresting: ['arrestor', 'arrester'],
  arrestor: ['arresting', 'arrester'],
  arrester: ['arresting', 'arrestor']
};

export function spacedCompounds(text) {
  const out = [];
  for (const word of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 8) continue;
    for (let i = 4; i <= word.length - 3; i++) {
      const left = word.slice(0, i);
      const right = word.slice(i);
      if (right.length < 3) continue;
      if (!/[aeiou]/.test(left) || !/[aeiou]/.test(right)) continue;
      if (!EQUIPMENT_PARTS.has(right)) continue;
      out.push(`${left} ${right}`);
    }
  }
  return [...new Set(out)];
}

export function shotSearchQueries(queries, entity) {
  const out = [];
  const push = (value) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text || out.includes(text)) return;
    out.push(text);
  };
  for (const query of queries || []) {
    push(query);
    const words = String(query || '').split(/\s+/).filter(Boolean);
    if (words.length > 4) push(words.slice(0, 4).join(' '));
    if (words.length > 2) push(words.slice(0, 3).join(' '));
  }
  push(entity);
  for (const extra of spacedCompounds(entity)) push(extra);
  for (const query of queries || []) {
    for (const extra of spacedCompounds(query)) push(extra);
  }
  return out.slice(0, 5);
}

function hayText(value) {
  if (typeof value === 'string') return value.toLowerCase();
  return `${value?.title || ''} ${value?.caption || ''} ${value?.description || ''} ${value?.categories || ''}`.toLowerCase();
}

function tokenPresent(token, value) {
  const hay = hayText(value);
  const collapsed = hay.replace(/[^a-z0-9]+/g, '');
  const forms = [token, ...(WORD_ALIASES[token] || [])];
  if (forms.some((form) => hay.includes(form) || collapsed.includes(form))) return true;
  // "engines" still names a photo titled "engine", without matching "engineering".
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 4) {
    const singular = token.slice(0, -1);
    if (new RegExp(`(?:^|[^a-z0-9])${singular}(?:[^a-z0-9]|$)`).test(hay)) return true;
  }
  if (!token.endsWith('s') && new RegExp(`(?:^|[^a-z0-9])${token}s(?:[^a-z0-9]|$)`).test(hay)) return true;
  return false;
}

export function tokenHitRate(text, hit) {
  const tokens = distinctiveTokens(text);
  if (!tokens.length) return 0;
  const matched = tokens.filter((token) => tokenPresent(token, hit));
  return matched.length / tokens.length;
}

export function usableWikidataHit(entity, hit) {
  const desc = String(hit?.description || '').trim().toLowerCase();
  if (!desc || desc === 'none') return false;
  if (/disambiguation|family name|surname|given name|video game|genus\b|species\b|taxon|fictional/.test(desc)) return false;
  const label = String(hit?.label || '').toLowerCase();
  const tokens = distinctiveTokens(entity);
  if (!tokens.length || !label) return false;
  const collapsed = label.replace(/[^a-z0-9]+/g, '');
  return tokens.some((token) => label.includes(token) || collapsed.includes(token));
}

function infographicTitle(title) {
  const name = String(title || '').replace(/^File:/i, '');
  if (/\b(list of|lista di|liste der|countries who|countries that|countries which|infographic|comparison|coat of arms|locator map)\b/i.test(name)) return true;
  if (/\boperators\b|operators\.(png|jpe?g|gif|svg|webp)/i.test(name)) return true;
  if (/\bin servizio\b/i.test(name)) return true;
  return false;
}

export function rejectionReason(hit, { query = '', kids = false, mediaOnly = false } = {}) {
  if (!hit) return 'empty';
  const title = String(hit.title || '');
  const categories = String(hit.categories || '');
  const description = String(hit.description || '');
  const mime = String(hit.mime || '').toLowerCase();
  const blob = `${title} ${categories} ${description}`.toLowerCase();
  if (/\.(pdf|djvu?|tiff?)(\b|$)/i.test(title) || /pdf|djvu|tiff/.test(mime)) return 'document scan';
  if (/\bpage\b/i.test(title) || /\bp(?:age)?[_\s.-]*\d{1,4}\b/i.test(title)) return 'page scan';
  if (/internet archive|bookscan|books uploaded by|google books|extracted from djvu/.test(blob)) return 'book scan';
  if (/\bai[- ]generated\b|stable diffusion|midjourney/i.test(title)) return 'generated image';
  if (mime && !ALLOWED_MIME.test(mime)) return `mime ${mime}`;
  if (!mime && hit.provider === 'commons') return 'mime missing';
  const knownSize = Number(hit.width) > 0 && Number(hit.height) > 0;
  if ((hit.provider === 'commons' || hit.provider === 'openverse') && !knownSize) return 'resolution';
  if (knownSize) {
    const longSide = Math.max(hit.width, hit.height);
    const shortSide = Math.min(hit.width, hit.height);
    const tiny = longSide < 1080 && (hit.width < 800 || hit.height < 800);
    const usableVideo = hit.kind === 'video' && longSide >= 640 && shortSide >= 360;
    if (tiny && !usableVideo) return 'resolution';
  }
  if (knownSize && !reasonableAspect(hit.width, hit.height)) return 'aspect';
  if (infographicTitle(title)) return 'map or diagram';
  if (!mediaOnly && !kids && !/\b(map|diagram)\b/i.test(query) && /\b(map|diagram|schematic|chart|blueprint|floor plan)\b/i.test(blob)) {
    return 'map or diagram';
  }
  return '';
}

export function keywordOverlap(entity, hit) {
  const tokens = distinctiveTokens(entity);
  const strong = tokens.filter((token) => token.length >= 6);
  if (!tokens.length) return { score: 0, ok: false, reason: 'no entity' };
  const matched = tokens.filter((token) => tokenPresent(token, hit));
  let score = matched.length / tokens.length;
  const lead = strong[0] || tokens[0];
  let leadOk = tokenPresent(lead, hit);
  let reason = matched.length ? 'keyword overlap' : `missing ${lead}`;
  if (!leadOk && (hit?.provider === 'pexels' || hit?.provider === 'pixabay')) {
    const query = String(hit.query || '');
    const viaQuery = tokens.filter((token) => tokenPresent(token, query));
    if (viaQuery.includes(lead)) {
      score = Math.max(score, viaQuery.length / tokens.length);
      leadOk = true;
      reason = 'stock query includes the entity';
    }
  }
  const quoted = String(hit?.query || '');
  const strongOk = strong.every((token) => tokenPresent(token, hit) || (reason === 'stock query includes the entity' && tokenPresent(token, quoted)));
  if (hit?.origin === 'category' && leadOk && strongOk) {
    score = Math.max(score, RELEVANCE_THRESHOLD);
    reason = 'commons category member';
  }
  const ok = leadOk && strongOk && score >= RELEVANCE_THRESHOLD;
  const missing = tokens.find((token) => !tokenPresent(token, hit) && !(reason === 'stock query includes the entity' && tokenPresent(token, quoted)));
  return { score, ok, reason: ok ? reason : `missing ${missing || lead}` };
}

export function commonsCategoryFromEntity(entity) {
  const direct = entity?.claims?.P373?.[0]?.mainsnak?.datavalue?.value;
  if (typeof direct === 'string' && direct.trim()) return direct.replace(/^Category:/, '').trim();
  const sitelink = entity?.sitelinks?.commonswiki?.title || '';
  if (sitelink.startsWith('Category:')) return sitelink.slice('Category:'.length).trim();
  return '';
}

function descriptiveText(hit) {
  const title = /^https?:/i.test(hit?.title || '') ? '' : (hit?.title || '');
  return `${title} ${hit?.caption || ''} ${hit?.description || ''} ${hit?.categories || ''}`.replace(/\s+/g, ' ').trim();
}

export function chooseRelevant(entity, groups, verdicts = [], used = new Set()) {
  const taken = new Set(used);
  const chosen = new Map();
  for (const group of groups) {
    const options = (group.candidates || []).map((candidate, index) => {
      const check = keywordOverlap(entity, candidate);
      const verdict = verdicts.find((item) => Number(item.shot) === group.shot && Number(item.index) === index);
      const stockWithoutText = (candidate.provider === 'pexels' || candidate.provider === 'pixabay') && !descriptiveText(candidate);
      const sceneStrong = check.ok && Number(candidate.sceneScore) >= 0.99;
      const grokNo = verdict?.yes === false && !stockWithoutText;
      if (grokNo && !sceneStrong) {
        return { ...candidate, score: check.score, relevant: false, reason: verdict.reason || 'grok rejected' };
      }
      const grokYes = verdict?.yes === true;
      if (!check.ok && !grokYes) return null;
      if (candidate.needsGrok && !grokYes) return null;
      return {
        ...candidate,
        score: Math.max(check.score, RELEVANCE_THRESHOLD),
        relevant: true,
        reason: (grokYes && verdict.reason) || check.reason
      };
    }).filter((hit) => hit?.relevant && !taken.has(`${hit.provider}:${hit.id}`));
    options.sort((a, b) => (Number(b.sceneScore) || 0) - (Number(a.sceneScore) || 0)
      || Number(b.kind === 'video') - Number(a.kind === 'video')
      || b.score - a.score
      || Number(b.origin === 'category') - Number(a.origin === 'category'));
    if (!options[0]) continue;
    taken.add(`${options[0].provider}:${options[0].id}`);
    chosen.set(group.shot, options[0]);
  }
  return chosen;
}

const RELEVANCE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['shot', 'index', 'yes', 'reason'],
        properties: {
          shot: { type: 'integer' },
          index: { type: 'integer' },
          yes: { type: 'boolean' },
          reason: { type: 'string' }
        }
      }
    }
  }
};

export function normalizeRelevanceAnswers(answers) {
  if (!Array.isArray(answers)) return [];
  return answers.map((item) => ({
    shot: Number(item?.shot),
    index: Number(item?.index),
    yes: item?.yes === true || item?.yes === 'true',
    reason: String(item?.reason || '').slice(0, 240)
  })).filter((item) => Number.isInteger(item.shot) && Number.isInteger(item.index) && item.shot >= 0 && item.index >= 0);
}

function salvageRelevanceAnswers(text) {
  const found = [];
  for (const block of String(text || '').match(/\{[^{}]*\}/g) || []) {
    const shot = /"shot"\s*:\s*(\d+)/.exec(block);
    const index = /"index"\s*:\s*(\d+)/.exec(block);
    const yes = /"yes"\s*:\s*(true|false)/.exec(block);
    if (!shot || !index || !yes) continue;
    const reason = /"reason"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(block);
    found.push({
      shot: Number(shot[1]),
      index: Number(index[1]),
      yes: yes[1] === 'true',
      reason: reason ? reason[1] : ''
    });
  }
  return found;
}

export function extractRelevanceAnswers(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  try {
    const parsed = parseJsonLoose(raw);
    const answers = normalizeRelevanceAnswers(parsed?.answers);
    if (answers.length) return answers;
    if (parsed && parsed.yes != null) return normalizeRelevanceAnswers([parsed]);
  } catch {
    // The model text is not JSON. Individual answer objects may still be intact.
  }
  return salvageRelevanceAnswers(raw);
}

export async function judgeRelevance(sceneText, entity, groups) {
  const rows = [];
  for (const group of groups) {
    (group.candidates || []).forEach((candidate, index) => {
      rows.push({ shot: group.shot, index, candidate });
    });
  }
  if (!rows.length || MOCK) return [];
  const prompt = `
You check whether a stock photo or clip matches one scene. You only see text. No vision.
Subject: ${entity}
Scene: ${sceneText}
The subject may be a place, a vehicle, a machine, or a part of one. A specific example counts: a named ship is an aircraft carrier, and a jet catching a wire is an arrested landing.
Say yes when the title, description, or categories show that subject. Say no for a scanned page, a map, a list, a diagram, a portrait, or a different subject. A shuttle carrier aircraft is not a navy aircraft carrier.
Candidates:
${rows.map((row) => `${row.shot}.${row.index} ${row.candidate.provider} query=${row.candidate.query || ''} ${[row.candidate.title, row.candidate.categories, row.candidate.description].filter(Boolean).join(' | ').slice(0, 280)}`).join('\n')}
Pexels and Pixabay rows often have no description. Say yes for those when the query names the subject and the title does not name a different one.
Return JSON: {"answers":[{"shot":0,"index":0,"yes":true,"reason":"short reason"}]}
`.trim();
  try {
    const out = await completeJSON(prompt, {
      maxTokens: 1600,
      temperature: 0,
      schema: RELEVANCE_SCHEMA,
      schemaName: 'relevance',
      mock: () => ({ answers: [] })
    });
    return normalizeRelevanceAnswers(out?.answers);
  } catch (error) {
    const salvaged = extractRelevanceAnswers(error.raw || '');
    if (salvaged.length) {
      console.warn(`[stock] relevance JSON repaired (${error.message}) - kept ${salvaged.length} answers`);
      return salvaged;
    }
    console.warn(`[stock] relevance check failed (${error.message}) - using keyword overlap`);
    return [];
  }
}
