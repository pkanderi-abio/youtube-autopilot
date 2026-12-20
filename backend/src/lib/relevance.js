// Decide whether a stock hit is actually about the scene. Scans and
// off-topic photos are rejected before a scene can count as real imagery.
// The model check is text only: title, description, and categories.

import { completeJSON, parseJsonLoose } from './llm.js';
import { setUsageStage } from './gemini.js';

export const RELEVANCE_THRESHOLD = 0.5;
export const CANDIDATES_PER_SHOT = 4;

const STOP = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'for', 'with', 'near', 'from', 'into', 'over', 'that', 'this']);

const ALLOWED_MIME = /^(image\/(jpeg|jpg|png|webp)|video\/(webm|ogg|mp4)|application\/ogg)$/i;

export function distinctiveTokens(entity) {
  const words = String(entity || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => !STOP.has(word));
  const long = words.filter((word) => word.length >= 4);
  return long.length ? long : words.filter((word) => word.length >= 3);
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

// Adjectives and title filler. "Hot Cross Buns" and "Pease Porridge Hot" name
// the food, not the temperature.
const KIDS_MODIFIERS = new Set([
  'hot', 'warm', 'fresh', 'sweet', 'yummy', 'tasty', 'golden', 'cozy', 'crispy', 'delicious', 'gooey', 'sticky',
  'soft', 'fluffy', 'fuzzy', 'nice', 'pretty', 'lovely', 'new', 'old', 'blind', 'cross', 'glowing', 'sparkling',
  'steaming', 'wooden', 'ceramic', 'plastic', 'metal', 'sour', 'salty', 'sugary', 'buttered', 'glazed', 'spicy',
  'story', 'stories', 'song', 'songs', 'rhyme', 'rhymes', 'fun', 'bedtime', 'mealtime', 'adventure'
]);

// Lyric actions are not picture subjects. "singing" and "sleeping" were searched
// after "Hot Cross Buns" failed to find a bun.
const KIDS_VERBS = new Set([
  'singing', 'sleeping', 'counting', 'jumping', 'running', 'walking', 'playing', 'eating', 'smelling',
  'baking', 'cooking', 'sharing', 'clapping', 'dancing', 'reading', 'flying', 'swimming', 'climbing',
  'ringing', 'popping', 'going', 'goes', 'finding', 'giving', 'having', 'helping', 'splashing',
  'waking', 'falling', 'rowing', 'count', 'pop'
]);

// When a title starts with a sound ("Baa Baa Black Sheep"), the picture is the
// animal, not the first word. Used only to pick among words already in the text.
const KIDS_OBJECTS = new Set([
  'sheep', 'lamb', 'hen', 'chicken', 'duck', 'cow', 'pig', 'dog', 'cat', 'horse', 'bird', 'mouse', 'mice', 'frog', 'fish', 'bee',
  'bun', 'buns', 'bakery', 'porridge',
  'star', 'moon', 'sun', 'shoe', 'door', 'knocker', 'stick', 'sticks', 'grass', 'tree', 'flower', 'cake', 'ball',
  'hat', 'bed', 'bus', 'car', 'train', 'boat', 'egg', 'wool', 'bear', 'fox', 'owl', 'spider', 'clock', 'bridge',
  'kitchen', 'cheese', 'bowl', 'spoon', 'kitten', 'mittens', 'boot', 'rain', 'cloud', 'rainbow', 'bell', 'well',
  'balloon', 'bucket', 'apple', 'bread', 'pie', 'pot', 'teddy', 'lantern', 'puddle', 'umbrella'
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
  mice: ['mice', 'mouse'],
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
  bed: ['bed'],
  bun: ['bun', 'buns'],
  buns: ['buns', 'bun'],
  bakery: ['bakery'],
  porridge: ['porridge']
};

export function normalizeKidsText(text) {
  return String(text || '')
    .replace(/door\s*-?\s*knockers?/gi, 'door knocker')
    .replace(/\b(kindling|firewood)\b/gi, 'sticks')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function kidsSkip(word) {
  return KIDS_DROP.has(word) || KIDS_MODIFIERS.has(word) || KIDS_VERBS.has(word);
}

export function kidsConcreteWords(text) {
  const seen = [];
  for (const word of normalizeKidsText(text).toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length < 3 || kidsSkip(word) || seen.includes(word)) continue;
    seen.push(word);
  }
  return seen;
}

// "buns" stays "buns" when that word is listed. "stars" becomes "star".
function canonicalObject(word) {
  if (KIDS_OBJECTS.has(word)) return word;
  if (word.endsWith('ies') && word.length > 4) {
    const singular = `${word.slice(0, -3)}y`;
    if (KIDS_OBJECTS.has(singular)) return singular;
  }
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) {
    const singular = word.slice(0, -1);
    if (KIDS_OBJECTS.has(singular)) return singular;
  }
  if (KIDS_OBJECTS.has(`${word}s`)) return `${word}s`;
  return '';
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
// Otherwise a known object wins ("buns" inside "one a penny, hot cross buns").
// The leftover head noun is the last word, so "Little Red Wagon" is wagon.
function kidsHead(nouns, compound) {
  if (compound === 'shoe buckle' || compound === 'shoe lace') return 'shoe';
  if (compound) return compound;
  for (const word of nouns) {
    const known = canonicalObject(word);
    if (known) return known;
  }
  return nouns.at(-1) || '';
}

export function kidsSubject(text) {
  const words = kidsConcreteWords(text);
  const nouns = words.filter((word) => !KIDS_COLORS.has(word));
  return kidsHead(nouns, kidsCompound(nouns));
}

function isKnownKidsSubject(subject) {
  const parts = String(subject || '').split(/\s+/).filter(Boolean);
  return parts.length > 0 && parts.every((part) => canonicalObject(part));
}

// Simpler-subject retry. A known picture object ("hen", "bakery") is kept.
// An adjective, verb, or lyric word ("sweet", "singing", "penny", "son")
// becomes the rhyme's own object, from the topic, then from the scene.
export function kidsRetrySubject(proposed, topic = '', sceneText = '') {
  const picked = kidsSubject(proposed);
  if (picked && isKnownKidsSubject(picked)) return picked;
  const fallback = kidsSubject(topic) || kidsSubject(sceneText);
  if (fallback) return fallback;
  return picked || 'animal';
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
  const head = kidsHead(nouns, compound) || 'animal';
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
  const head = kidsHead(nouns, compound) || 'animal';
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
  if (kids) {
    const base = kidsSearchQueries(entity, queries);
    const extra = (queries || []).map((query) => kidsConcreteWords(query).join(' ')).filter(Boolean);
    return [...new Set([...base, ...extra])].slice(0, 6);
  }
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
  if (/disambiguation|family name|surname|given name|video game|genus\b|species\b|taxon|fictional|\b(?:rock|pop|metal|punk|music|musical)?\s*band\b|\bmusical group\b|\balbum\b|\bsong\b|\bsingle\b|\bfilm\b|\btelevision\b|\btv series\b|\bnovel\b|\bmusician\b|\bsinger\b|\bactor\b/.test(desc)) return false;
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

const KIDS_OFF_TOPIC = /\b(usb|barbecue|bbq|hockey|lacrosse|ice-?cream|chocolate|selfie|gun|rifle|pistol|beer|wine|cigarette|nude|gore|horror|logo|wordmark|screenshot|lease|restaurant|county|icon|symbol|outline|line\s?art|coloring\s?page|monochrome|pirate|pirates|anchor|odd|strange)\b/i;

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

// One line per file: everything its page says about it, shortened.
export function candidateLine(id, candidate) {
  const clean = (value, max) => String(value || '').replace(/^File:/i, '').replace(/\s+/g, ' ').trim().slice(0, max);
  const categories = String(candidate?.categories || '')
    .split(/[|,]/)
    .map((part) => part.replace(/^Category:/i, '').trim())
    .filter(Boolean)
    .slice(0, 4)
    .join(', ');
  const parts = [clean(candidate?.title, 100), clean(candidate?.description, 160), clean(categories, 120)].filter(Boolean);
  return `${id} | ${parts.join(' | ') || '(no text)'}`;
}

// A query about a landing or bolter should outrank a museum close-up of the part.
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

// Best approved picture for each shot. A file the model did not approve is
// never used, however well its title matches: a newspaper page and the wrong
// building both once got into a video because they shared a word or two.
export function chooseRelevant(groups, used = new Set()) {
  const taken = new Set(used);
  const chosen = new Map();
  const rank = (hit) => (Number(hit.sceneScore) || 0) + actionBias(hit.query, hit);
  for (const group of groups) {
    const [best] = (group.candidates || [])
      .filter((hit) => hit.approved && !taken.has(`${hit.provider}:${hit.id}`))
      .sort((a, b) => rank(b) - rank(a)
        || Number(b.kind === 'video') - Number(a.kind === 'video')
        || b.score - a.score
        || Number(b.origin === 'category') - Number(a.origin === 'category'));
    if (!best) continue;
    taken.add(`${best.provider}:${best.id}`);
    chosen.set(group.shot, best);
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

// Rows are { id, scene, line, entity, candidate }, in scene order.
export function relevancePrompt(rows, topic = '') {
  const lines = [];
  let scene = null;
  for (const row of rows) {
    if (row.scene !== scene) lines.push(`\nSpoken: "${row.line}" Subject: ${row.entity}`);
    scene = row.scene;
    lines.push(candidateLine(row.id, row.candidate));
  }
  return `
You approve pictures for a video${topic ? ` about "${topic}"` : ''}. Under each spoken line are the files found for it, as "id | what the file's page says". You cannot see the pictures.
Say ok when the file clearly shows the subject, or something a viewer would expect to see while that line is spoken.
Sharing a word with the line is not enough. Say not ok for:
- a different place, building, object, or event than the line is about
- a newspaper, document, book page, poster, logo, map, or diagram, unless the line is about one
- a product or brand photo that would look like an advert
- text that does not tell you what the picture shows
${lines.join('\n')}

Answer for every id. Return JSON only: {"answers":[{"id":0,"ok":true}]}
`.trim();
}

const ANSWERS = (rows) => ({
  maxTokens: 400 + rows.length * 20,
  schema: RELEVANCE_SCHEMA,
  mock: () => ({ answers: rows.map((row) => ({ id: row.id, ok: true })) })
});

async function askBatch(rows, ask) {
  try {
    return normalizeRelevanceAnswers((await ask(rows))?.answers);
  } catch (error) {
    // A limit or an outage fails the run. Broken JSON may still hold answers.
    if (error.name === 'LlmError') throw error;
    const answers = extractRelevanceAnswers(error.raw || '');
    console.warn(`[stock] picture check reply unusable (${error.message}) - kept ${answers.length} of ${rows.length} answers`);
    return answers;
  }
}

// Returns the approved ids. Rows the model skips are asked about once more,
// and one that never gets an answer is not approved.
async function approve(rows, batchSize, ask) {
  if (!rows.length) return new Set();
  setUsageStage('relevance');
  const verdicts = new Map();
  for (let round = 0; round < 2; round++) {
    const missing = rows.filter((row) => !verdicts.has(row.id));
    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const asked = new Set(batch.map((row) => row.id));
      for (const answer of await askBatch(batch, ask)) {
        if (asked.has(answer.index)) verdicts.set(answer.index, answer.yes);
      }
    }
  }
  if (!verdicts.size) throw new Error('The model gave no usable answer about the pictures');
  return new Set([...verdicts].filter(([, yes]) => yes).map(([id]) => id));
}

// First pass, on text: every candidate's title, description, and categories.
export function judgeRelevance(rows, { topic = '', complete = completeJSON } = {}) {
  return approve(rows, 80, (batch) => complete(relevancePrompt(batch, topic), ANSWERS(batch)));
}

function looksPrompt(topic) {
  return `
You approve pictures for a vertical or wide video${topic ? ` about "${topic}"` : ''}. Each picture is shown already cropped the way viewers will see it. A picture with three panels is a clip: the panels are moments from it.
Before each picture is its id, the line spoken while it is on screen, and the subject it should show.
Say ok when the subject, or something that clearly belongs with the line, is what a viewer would notice first.
Say not ok when:
- the subject is cropped out, tiny, or hidden behind people or traffic
- it shows a different place, object, or time than the line is about, even if it looks similar
- it is mostly text, a screenshot, a logo, or packaging
- it is blank, very dark, or too blurred to recognise
- it has a grey and white checkerboard behind it, or a watermark across it

Answer for every id. Return JSON only: {"answers":[{"id":0,"ok":true}]}
`.trim();
}

// Second pass, on the pictures themselves. Rows carry `jpeg`, the cropped
// preview: titles lie, and a good photo can lose its subject in the crop.
export function judgeLooks(rows, { topic = '', complete = completeJSON } = {}) {
  return approve(rows, 16, (batch) => complete(looksPrompt(topic), {
    ...ANSWERS(batch),
    images: batch.map((row) => ({ label: `id ${row.id}. Spoken: "${row.line}" Subject: ${row.entity}`, jpeg: row.jpeg }))
  }));
}
