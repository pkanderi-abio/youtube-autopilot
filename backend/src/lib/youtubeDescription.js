// YouTube's videos.insert rejects snippet.description when it contains
// "<" or ">" or exceeds the field limit. The Data API reference (updated
// December 2026) says 5,000 characters. For years the same field was
// specified as 5,000 bytes, and both failures come back as
// invalidDescription. UTF-8 byte length is the stricter ceiling: a string
// of at most 5,000 bytes is also at most 5,000 characters, because every
// Unicode scalar value encodes to at least one byte. Buffer.byteLength is
// the count that still fits when the two units differ (accented credits,
// emoji). Callers append hashtags after the description, so the budget
// below reserves room for them.

export const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000;

export const VISUAL_CREDIT_HEADER = 'Visual attribution (CC BY / CC BY-SA):';
export const VISUAL_SOURCES_PREFIX = 'Visual sources: ';

export function descriptionBytes(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8');
}

export function stripAngleBrackets(text) {
  return String(text ?? '').replace(/[<>]/g, '');
}

// One catalogue line per asset. Cards are not credits. Commas are turned
// into spaces so the joined list can be cut on ", " without splitting a name.
export function visualSourceEntry(source) {
  if (!source || source.provider === 'card') return '';
  const line = `${source.provider} ${source.kind || 'image'} ${source.id}${source.user ? ` (${source.user})` : ''}`;
  return stripAngleBrackets(line).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
}

export function uniqueSourceEntries(sources) {
  const seen = new Set();
  const entries = [];
  for (const source of sources || []) {
    const entry = visualSourceEntry(source);
    if (!entry) continue;
    const key = `${source.provider}\0${source.kind || 'image'}\0${String(source.id)}`;
    if (seen.has(key) || seen.has(entry)) continue;
    seen.add(key);
    seen.add(entry);
    entries.push(entry);
  }
  return entries;
}

function uniqueLines(lines) {
  const seen = new Set();
  const kept = [];
  for (const line of lines || []) {
    const clean = stripAngleBrackets(line).replace(/\s+/g, ' ').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    kept.push(clean);
  }
  return kept;
}

function cleanHashtags(hashtags) {
  return (Array.isArray(hashtags) ? hashtags : [])
    .map((tag) => stripAngleBrackets(tag).trim())
    .filter(Boolean);
}

// Hashtags ride on the uploaded description, so a tag list that cannot
// fit is shortened from the end before the body is measured.
function fitHashtags(hashtags) {
  const kept = [];
  for (const tag of cleanHashtags(hashtags)) {
    const suffix = `\n\n${[...kept, tag].join(' ')}`;
    if (descriptionBytes(suffix) <= YOUTUBE_DESCRIPTION_MAX_BYTES) kept.push(tag);
  }
  return kept;
}

function splitVisualBlocks(description) {
  let head = String(description ?? '').trim();
  let sources = [];
  let credits = [];

  const sourceMarker = `\n\n${VISUAL_SOURCES_PREFIX}`;
  const sourceStart = head.startsWith(VISUAL_SOURCES_PREFIX) ? 0 : head.lastIndexOf(sourceMarker);
  if (sourceStart !== -1) {
    const listStart = sourceStart === 0 ? VISUAL_SOURCES_PREFIX.length : sourceStart + sourceMarker.length;
    const list = head.slice(listStart);
    if (!list.includes('\n')) {
      sources = list.split(', ').map((entry) => entry.trim()).filter(Boolean);
      head = head.slice(0, sourceStart).trim();
    }
  }

  const creditMarker = `\n\n${VISUAL_CREDIT_HEADER}\n`;
  const creditLead = `${VISUAL_CREDIT_HEADER}\n`;
  const creditStart = head.startsWith(creditLead) ? 0 : head.lastIndexOf(creditMarker);
  if (creditStart !== -1) {
    const listStart = creditStart === 0 ? creditLead.length : creditStart + creditMarker.length;
    const list = head.slice(listStart);
    if (!list.includes('\n\n')) {
      credits = list.split('\n').map((line) => line.trim()).filter(Boolean);
      head = head.slice(0, creditStart).trim();
    }
  }

  return { head, credits, sources };
}

function assemble(head, credits, sources) {
  const blocks = [];
  if (head) blocks.push(head);
  if (credits.length) blocks.push(`${VISUAL_CREDIT_HEADER}\n${credits.join('\n')}`);
  if (sources.length) blocks.push(`${VISUAL_SOURCES_PREFIX}${sources.join(', ')}`);
  return blocks.join('\n\n');
}

function joinUpload(body, suffix) {
  if (!suffix) return body;
  if (!body) return suffix.trim();
  return `${body}${suffix}`;
}

// Shorten to a byte budget on a paragraph, sentence, clause, or word
// boundary. The slice itself is already on a code-point boundary, so a
// string with no break (a long URL, a run of emoji) stays valid UTF-8.
export function trimToByteBudget(text, budget) {
  const value = String(text ?? '');
  if (budget <= 0) return '';
  if (descriptionBytes(value) <= budget) return value;
  const points = Array.from(value);
  let used = 0;
  let end = 0;
  for (; end < points.length; end += 1) {
    const size = Buffer.byteLength(points[end], 'utf8');
    if (used + size > budget) break;
    used += size;
  }
  const slice = points.slice(0, end).join('');
  const cuts = [
    lastBreak(slice, '\n\n'),
    lastSentence(slice),
    lastBreak(slice, '\n'),
    lastBreak(slice, ', '),
    lastBreak(slice, ' ')
  ].filter((index) => index > 0);
  if (!cuts.length) return slice;
  return slice.slice(0, Math.max(...cuts)).trimEnd();
}

function lastBreak(slice, token) {
  const at = slice.lastIndexOf(token);
  return at > 0 ? at : -1;
}

function lastSentence(slice) {
  let best = -1;
  for (const mark of ['. ', '! ', '? ', '.\n', '!\n', '?\n']) {
    const at = slice.lastIndexOf(mark);
    if (at > 0) best = Math.max(best, at + 1);
  }
  return best;
}

// Keep a leading run of items. The first item that does not fit ends the
// list, so the cut lands on a whole credit line or a whole source entry.
function takePrefix(items, fits) {
  const kept = [];
  for (const item of items) {
    if (!fits([...kept, item])) break;
    kept.push(item);
  }
  return kept;
}

// Description text stays whole. CC BY / CC BY-SA lines are kept ahead of
// the source catalogue. Only the catalogue (then credit lines, from the
// end) is shortened when the upload, including hashtags, would pass 5,000
// bytes. The description text is cut only when it alone cannot fit.
export function fitYoutubeDescription(description, hashtags = []) {
  const stripped = stripAngleBrackets(description).trim();
  const parts = splitVisualBlocks(stripped);
  const credits = uniqueLines(parts.credits);
  const sources = uniqueLines(parts.sources);
  const tags = fitHashtags(hashtags);
  const suffix = tags.length ? `\n\n${tags.join(' ')}` : '';
  const budget = YOUTUBE_DESCRIPTION_MAX_BYTES - descriptionBytes(suffix);

  let head = parts.head;
  const originalHead = head;
  if (descriptionBytes(head) > budget) head = trimToByteBudget(head, budget).trim();
  const baseTrimmed = head !== originalHead;

  // Head is already within budget. Credits and sources are added only when
  // they fit in what is left, which does not cut the description text again.
  const keptCredits = takePrefix(credits, (lines) => descriptionBytes(assemble(head, lines, [])) <= budget);
  const keptSources = takePrefix(sources, (lines) => descriptionBytes(assemble(head, keptCredits, lines)) <= budget);

  let body = assemble(head, keptCredits, keptSources);
  let uploaded = joinUpload(body, suffix);
  if (descriptionBytes(uploaded) > YOUTUBE_DESCRIPTION_MAX_BYTES) {
    body = trimToByteBudget(stripAngleBrackets(body), budget).trim();
    uploaded = joinUpload(body, suffix);
  }

  return {
    description: body,
    uploaded,
    credits: keptCredits,
    sources: keptSources,
    droppedCredits: credits.length - keptCredits.length,
    droppedSources: sources.length - keptSources.length,
    baseTrimmed
  };
}

export function youtubeUploadDescription(description, hashtags = []) {
  return fitYoutubeDescription(description, hashtags).uploaded;
}
