// Decide whether a stock hit is actually about the scene. Scans and
// off-topic photos are rejected before a scene can count as real imagery.
// The model check is text only: title, description, and categories.

import { completeJSON, MOCK, parseJsonLoose } from './llm.js';
import { relevanceModel, setUsageStage } from './xai.js';

export const RELEVANCE_THRESHOLD = 0.5;
export const CANDIDATES_PER_SHOT = 4;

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

// Style, camera, and mood words that made Storytime queries miss. "cartoon red
// doorknocker round door pastel cartoon" returns nothing; "door knocker" and
// "hen clipart" do not.
const KIDS_DROP = new Set([
  'cartoon', 'cartoons', 'illustration', 'illustrations', 'drawing', 'drawings', 'vector', 'clipart', 'clip', 'art',
  'pastel', 'shiny', 'friendly', 'plump', 'cute', 'adorable', 'whimsical', 'colorful', 'colourful', 'bright', 'soft',
  'gentle', 'sunny', 'happy', 'smiling', 'waving', 'simple', 'flat', 'digital', 'painted', 'watercolor', 'watercolour',
  'sketch', 'animated', 'animation', 'style', 'styles',
  'close', 'wide', 'shot', 'shots', 'detail', 'overhead', 'angle', 'lighting', 'cinematic', 'view', 'scene', 'frame',
  'background', 'foreground', 'picture', 'image', 'video',
  'lifted', 'lifting', 'standing', 'sitting', 'looking', 'showing', 'holding', 'picked', 'picking',
  'straight', 'row', 'rows', 'along', 'each', 'step', 'steps', 'very', 'little', 'small', 'large', 'huge', 'tiny', 'round',
  'scary', 'spooky', 'dark', 'toddler', 'baby', 'child', 'children', 'kids', 'nursery', 'playful', 'cheerful',
  'big', 'fat', 'from', 'with', 'that', 'this', 'into', 'over', 'near', 'and', 'the', 'for'
]);

const KIDS_COLORS = new Set(['red', 'blue', 'green', 'yellow', 'pink', 'purple', 'orange', 'black', 'white', 'brown', 'gold', 'grey', 'gray']);

// When a title starts with a sound ("Baa Baa Black Sheep"), the picture is the
// animal, not the first word. Used only to pick among words already in the text.
const KIDS_OBJECTS = new Set([
  'sheep', 'lamb', 'hen', 'chicken', 'duck', 'cow', 'pig', 'dog', 'cat', 'horse', 'bird', 'mouse', 'frog', 'fish', 'bee',
  'star', 'moon', 'sun', 'shoe', 'door', 'knocker', 'stick', 'sticks', 'grass', 'tree', 'flower', 'cake', 'ball',
  'hat', 'bed', 'bus', 'car', 'train', 'boat', 'egg', 'wool', 'bear', 'fox', 'owl', 'spider', 'clock', 'bridge'
]);

const KIDS_ALIAS = {
  hen: ['hen', 'chicken'],
  chicken: ['chicken', 'hen'],
  duck: ['duck', 'duckling'],
  stick: ['stick'],
  sticks: ['stick'],
  shoe: ['shoe'],
  buckle: ['buckle'],
  knocker: ['knocker', 'doorknocker'],
  door: ['door'],
  sheep: ['sheep', 'lamb'],
  lamb: ['lamb', 'sheep'],
  star: ['star'],
  cow: ['cow'],
  pig: ['pig'],
  dog: ['dog', 'puppy'],
  cat: ['cat', 'kitten'],
  bird: ['bird'],
  mouse: ['mouse', 'mice'],
  fish: ['fish'],
  frog: ['frog'],
  bus: ['bus'],
  car: ['car'],
  sun: ['sun'],
  moon: ['moon'],
  egg: ['egg'],
  bee: ['bee'],
  grass: ['grass'],
  tree: ['tree'],
  flower: ['flower'],
  cake: ['cake'],
  ball: ['ball'],
  book: ['book'],
  hat: ['hat'],
  bed: ['bed']
};

export function normalizeKidsText(text) {
  return String(text || '')
    .replace(/door\s*-?\s*knockers?/gi, 'door knocker')
    .replace(/\b(kindling|firewood)\b/gi, 'sticks')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function kidsConcreteWords(text) {
  const seen = [];
  for (const word of normalizeKidsText(text).toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 3 || KIDS_DROP.has(word) || seen.includes(word)) continue;
    seen.push(word);
  }
  return seen;
}

function kidsCompound(nouns) {
  const pairs = [['door', 'knocker'], ['shoe', 'buckle'], ['shoe', 'lace']];
  for (const [left, right] of pairs) {
    if (nouns.includes(left) && nouns.includes(right)) return `${left} ${right}`;
  }
  return '';
}

// "shoe buckle" clip art is flags and alphabets. "shoe clipart" is a shoe.
// "door knocker" clip art is a knocker, so that compound stays whole.
function kidsHead(nouns, compound) {
  if (compound === 'shoe buckle' || compound === 'shoe lace') return 'shoe';
  if (compound) return compound;
  return nouns.find((word) => KIDS_OBJECTS.has(word)) || nouns[0] || 'animal';
}

// Specific phrase, the object alone, then a child-safe clip-art query.
// Colors stay off the clip-art search: "yellow hen cartoon" matches nothing,
// and "hen clipart" matches a hen drawing.
export function kidsSearchQueries(entity, queries = []) {
  const fromEntity = kidsConcreteWords(entity);
  const fromQueries = kidsConcreteWords((queries || []).join(' '));
  const source = fromEntity.length ? fromEntity : fromQueries;
  const color = [...fromEntity, ...fromQueries].find((word) => KIDS_COLORS.has(word));
  const nouns = source.filter((word) => !KIDS_COLORS.has(word));
  const compound = kidsCompound(nouns);
  const head = kidsHead(nouns, compound);
  const alone = head;
  const out = [];
  const push = (value) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (text && !out.includes(text)) out.push(text);
  };
  const specific = color && !String(head).includes(' ') ? `${color} ${alone}` : alone;
  push(specific);
  push(alone);
  push(`${head} clipart`);
  return out.slice(0, 3);
}

export function kidsSubjectTokens(entity) {
  const words = kidsConcreteWords(entity);
  const nouns = words.filter((word) => !KIDS_COLORS.has(word));
  const compound = kidsCompound(nouns);
  const head = kidsHead(nouns, compound);
  const parts = String(head).split(/\s+/).filter(Boolean);
  const tokens = parts.flatMap((part) => KIDS_ALIAS[part] || [part]);
  return [...new Set(tokens)];
}

export function anchorQueries(entity, queries, kids = false) {
  if (kids) return kidsSearchQueries(entity, queries);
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

export function shotSearchQueries(queries, entity, { kids = false } = {}) {
  if (kids) return kidsSearchQueries(entity, queries);
  const out = [];
  const push = (value) => {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text || out.includes(text)) return;
    out.push(text);
  };
  const list = (queries || []).map((query) => String(query || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (list[0]) push(list[0]);
  push(entity);
  for (const query of list) {
    push(query);
    const words = query.split(/\s+/).filter(Boolean);
    if (words.length > 4) push(words.slice(0, 4).join(' '));
    if (words.length > 2) push(words.slice(0, 3).join(' '));
  }
  for (const extra of spacedCompounds(entity)) push(extra);
  for (const query of list) {
    for (const extra of spacedCompounds(query)) push(extra);
  }
  return out.slice(0, 6);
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
  if (/\bincorporated and unincorporated\b/i.test(name)) return true;
  if (/\boperators\b|operators\.(png|jpe?g|gif|svg|webp)/i.test(name)) return true;
  if (/\bin servizio\b/i.test(name)) return true;
  return false;
}

export function rejectionReason(hit, { query = '', kids = false, mediaOnly = false, entity = '' } = {}) {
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
  if (!mediaOnly && !/\b(map|diagram)\b/i.test(query) && /\b(map|diagram|schematic|chart|blueprint|floor plan)\b/i.test(blob)) {
    return 'map or diagram';
  }
  if (kids && !mediaOnly && kidsOffTopic(entity, hit)) return 'off topic';
  return '';
}

const KIDS_OFF_TOPIC = /\b(usb|barbecue|bbq|hockey|lacrosse|ice-?cream|chocolate|selfie|gun|rifle|pistol|beer|wine|cigarette|nude|gore|horror|logo|wordmark|screenshot|lease|restaurant|county)\b/i;

function kidsOffTopic(entity, hit) {
  const blob = `${hit?.title || ''} ${hit?.categories || ''} ${hit?.description || ''}`.toLowerCase();
  const subject = String(entity || '').toLowerCase();
  if (/\b(portrait|selfie|businessman|businesswoman)\b/.test(blob)) return true;
  if (/\bcartoon\s+(?:man|woman|guy)\b/.test(blob)) return true;
  if (/\b(woman|women)\b/.test(blob)) return true;
  const found = blob.match(KIDS_OFF_TOPIC) || [];
  return found.some((word) => !subject.includes(word));
}

function kidsWordHit(token, hit) {
  const hay = hayText(hit);
  const escaped = String(token || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:s|es)?(?:[^a-z0-9]|$)`);
  if (re.test(hay)) return true;
  // "door knocker" still matches the closed form. Short words stay on a
  // boundary so "hen" does not match "Henning".
  if (token.length >= 6 && hay.replace(/[^a-z0-9]+/g, '').includes(token)) return true;
  return false;
}

export function keywordOverlap(entity, hit, { kids = false } = {}) {
  if (kids) {
    const tokens = kidsSubjectTokens(entity);
    if (!tokens.length) return { score: 0, ok: false, reason: 'no entity' };
    const matched = tokens.filter((token) => kidsWordHit(token, hit));
    const ok = matched.length > 0;
    const lead = tokens[0];
    return { score: ok ? matched.length / tokens.length : 0, ok, reason: ok ? 'keyword overlap' : `missing ${lead}` };
  }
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

// Used when the model answer is missing. Category membership is not required:
// title, description, or categories may overlap the entity or the scene query
// ("aircraft carrier", "arrested landing").
export function keywordFallbackOk(entity, hit) {
  const check = keywordOverlap(entity, hit);
  if (check.ok) return check;
  const tokens = [...new Set(distinctiveTokens([entity, hit?.query].filter(Boolean).join(' ')))];
  if (tokens.length < 2 || tokenHitRate(entity, hit) <= 0) return check;
  const matched = tokens.filter((token) => tokenPresent(token, hit));
  const score = matched.length / tokens.length;
  const ok = matched.length >= 2 && score >= RELEVANCE_THRESHOLD;
  return { score: Math.max(score, check.score), ok, reason: ok ? 'keyword overlap' : check.reason };
}

const ACTION = /\b(land(?:ing|ings)?|launch(?:es|ed)?|take-?off|bolter|snag(?:ging|s)?|arrest(?:ed|ing|s)?|catapult|trap(?:ped|ping)?|recover(?:y|ing|s)?|overhead|reeve[sd]?|snapping|catch(?:es|ing)?|caught)\b/i;
const STATIC_SHOT = /\b(museum|exhibit|on display|static display|preserved|air\s?expo|airshow)\b/i;

// A query about a landing or bolter should outrank a museum close-up of the part.
export function autoAccept(entity, candidate) {
  if (!candidate) return false;
  if (candidate.origin === 'category') return true;
  return keywordOverlap(entity, candidate).ok;
}

export function compactCandidateLine(id, entity, candidate) {
  const title = String(candidate?.title || candidate?.query || '')
    .replace(/^File:/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  const categories = String(candidate?.categories || '')
    .split(/[|,]/)
    .map((part) => part.replace(/^Category:/i, '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(', ');
  return `${id} ${entity} | ${title}${categories ? ` | ${categories}` : ''}`;
}

export function actionBias(query, hit) {
  if (!ACTION.test(String(query || ''))) return 0;
  const hay = hayText(hit);
  let bias = 0;
  if (ACTION.test(hay)) bias += 0.4;
  if (STATIC_SHOT.test(hay)) bias -= 0.5;
  return bias;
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

export function chooseRelevant(entity, groups, verdicts = [], used = new Set(), { kids = false } = {}) {
  const taken = new Set(used);
  const chosen = new Map();
  for (const group of groups) {
    const options = (group.candidates || []).map((candidate, index) => {
      if (kids && kidsOffTopic(entity, candidate)) return null;
      const check = keywordOverlap(entity, candidate, { kids });
      const fallback = kids ? check : keywordFallbackOk(entity, candidate);
      const verdict = verdicts.find((item) => Number(item.shot) === group.shot && Number(item.index) === index);
      const stockWithoutText = (candidate.provider === 'pexels' || candidate.provider === 'pixabay') && !descriptiveText(candidate);
      const sceneStrong = fallback.ok && Number(candidate.sceneScore) >= 0.99;
      const grokNo = verdict?.yes === false && !stockWithoutText;
      const grokYes = verdict?.yes === true;
      const trusted = autoAccept(entity, candidate);
      if (grokNo && !sceneStrong) {
        return { ...candidate, score: check.score, relevant: false, reason: verdict.reason || 'grok rejected' };
      }
      if (!trusted && !grokYes && !fallback.ok) return null;
      const reason = trusted
        ? (candidate.origin === 'category' ? (check.ok ? check.reason : 'commons category member') : (check.reason || 'keyword overlap'))
        : ((grokYes && verdict.reason) || fallback.reason || check.reason);
      return {
        ...candidate,
        score: Math.max(fallback.score, check.score, RELEVANCE_THRESHOLD),
        relevant: true,
        reason
      };
    }).filter((hit) => hit?.relevant && !taken.has(`${hit.provider}:${hit.id}`));
    const rank = (hit) => (Number(hit.sceneScore) || 0) + actionBias(hit.query, hit);
    options.sort((a, b) => rank(b) - rank(a)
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
        required: ['id', 'ok'],
        properties: {
          id: { type: 'integer' },
          ok: { type: 'boolean' }
        }
      }
    }
  }
};

function flag(value) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

export function normalizeRelevanceAnswers(answers) {
  if (!Array.isArray(answers)) return [];
  return answers.map((item) => ({
    shot: item?.shot == null ? 0 : Number(item.shot),
    index: Number(item?.index ?? item?.id),
    yes: flag(item?.yes) ?? flag(item?.ok),
    reason: String(item?.reason || '').slice(0, 240)
  })).filter((item) => Number.isInteger(item.shot) && Number.isInteger(item.index) && item.shot >= 0 && item.index >= 0 && item.yes != null);
}

function salvageRelevanceAnswers(text) {
  const found = [];
  for (const block of String(text || '').match(/\{[^{}]*\}/g) || []) {
    const shot = /"shot"\s*:\s*(\d+)/.exec(block);
    const index = /"index"\s*:\s*(\d+)/.exec(block);
    const id = /"id"\s*:\s*(\d+)/.exec(block);
    const yes = /"yes"\s*:\s*(true|false)/.exec(block);
    const ok = /"ok"\s*:\s*(true|false)/.exec(block);
    const picked = yes || ok;
    const at = index || id;
    if (!at || !picked) continue;
    const reason = /"reason"\s*:\s*"((?:\\.|[^"\\])*)"/.exec(block);
    found.push({
      shot: shot ? Number(shot[1]) : 0,
      index: Number(at[1]),
      yes: picked[1] === 'true',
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

export function relevancePrompt(rows) {
  return `
You check stock photos and clips for one video. You only see a short title and up to three categories. No vision.
Each line is "id subject | title | categories". Say ok when the file is about that subject. A named ship counts for an aircraft carrier. A jet on a flight deck counts for an arrested landing.
Say not ok for a scanned page, a map, a list, a diagram, a portrait, or a different subject.
Lines:
${rows.map((row) => compactCandidateLine(row.id, row.entity, row.candidate)).join('\n')}
Return JSON only: {"answers":[{"id":0,"ok":true}]}
`.trim();
}

async function askRelevance(prompt) {
  try {
    const out = await completeJSON(prompt, {
      maxTokens: 800,
      temperature: 0,
      schema: RELEVANCE_SCHEMA,
      schemaName: 'relevance',
      model: relevanceModel(),
      reasoning: 'low',
      mock: () => ({ answers: [] })
    });
    const answers = normalizeRelevanceAnswers(out?.answers);
    if (answers.length) return answers;
    return extractRelevanceAnswers(JSON.stringify(out || ''));
  } catch (error) {
    const salvaged = extractRelevanceAnswers(error.raw || '');
    if (salvaged.length) {
      console.warn(`[stock] relevance JSON repaired (${error.message}) - kept ${salvaged.length} answers`);
      return salvaged;
    }
    throw error;
  }
}

// One call for the whole video. Rows are the candidates that were not auto-accepted.
export async function judgeRelevance(rows) {
  if (!rows?.length || MOCK) return [];
  setUsageStage('relevance');
  const prompt = relevancePrompt(rows);
  console.log(`[stock] relevance checking ${rows.length} candidates in one call (${relevanceModel()})`);
  let answers = [];
  try {
    answers = await askRelevance(prompt);
  } catch (error) {
    console.warn(`[stock] relevance check failed (${error.message}) - retrying`);
    try {
      answers = await askRelevance(prompt);
    } catch (retryError) {
      console.warn(`[stock] relevance check failed (${retryError.message}) - using keyword overlap`);
      return [];
    }
  }
  return answers.map((answer) => ({ id: answer.index, yes: answer.yes, reason: answer.reason || '' }));
}
