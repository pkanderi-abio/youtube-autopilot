// Decide whether a stock hit is actually about the scene. Scans and
// off-topic photos are rejected before a scene can count as real imagery.
// The model check is text only: title, description, and categories.

import { completeJSON, MOCK } from './llm.js';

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
  return ratio >= 0.35 && ratio <= 2.8;
}

export function rejectionReason(hit, { query = '', kids = false } = {}) {
  if (!hit) return 'empty';
  const title = String(hit.title || '');
  const categories = String(hit.categories || '');
  const description = String(hit.description || '');
  const mime = String(hit.mime || '').toLowerCase();
  const blob = `${title} ${categories} ${description}`.toLowerCase();
  if (/\.(pdf|djvu?|tiff?)(\b|$)/i.test(title) || /pdf|djvu|tiff/.test(mime)) return 'document scan';
  if (/\bpage\b/i.test(title) || /\bp(?:age)?[_\s.-]*\d{1,4}\b/i.test(title)) return 'page scan';
  if (/internet archive|bookscan|books uploaded by|google books|extracted from djvu/.test(blob)) return 'book scan';
  if (mime && !ALLOWED_MIME.test(mime)) return `mime ${mime}`;
  if (!mime && hit.provider === 'commons') return 'mime missing';
  const knownSize = Number(hit.width) > 0 && Number(hit.height) > 0;
  if ((hit.provider === 'commons' || hit.provider === 'openverse') && !knownSize) return 'resolution';
  if (knownSize && (Math.max(hit.width, hit.height) < 1080 && (hit.width < 800 || hit.height < 800))) return 'resolution';
  if (knownSize && !reasonableAspect(hit.width, hit.height)) return 'aspect';
  if (!kids && !/\b(map|diagram)\b/i.test(query) && /\b(map|diagram|schematic|chart|blueprint|floor plan)\b/i.test(blob)) {
    return 'map or diagram';
  }
  return '';
}

export function keywordOverlap(entity, hit) {
  const tokens = distinctiveTokens(entity);
  const strong = tokens.filter((token) => token.length >= 6);
  const hay = `${hit?.title || ''} ${hit?.caption || ''} ${hit?.description || ''} ${hit?.categories || ''}`.toLowerCase();
  if (!tokens.length) return { score: 0, ok: false, reason: 'no entity' };
  const matched = tokens.filter((token) => hay.includes(token));
  let score = matched.length / tokens.length;
  let reason = matched.length ? 'keyword overlap' : `missing ${strong[0] || tokens[0]}`;
  const lead = strong[0] || tokens[0];
  let leadOk = hay.includes(lead);
  if (!leadOk && (hit?.provider === 'pexels' || hit?.provider === 'pixabay')) {
    const query = String(hit.query || '').toLowerCase();
    const viaQuery = tokens.filter((token) => query.includes(token));
    if (viaQuery.includes(lead)) {
      score = Math.max(score, viaQuery.length / tokens.length);
      leadOk = true;
      reason = 'stock query includes the entity';
    }
  }
  if (hit?.origin === 'category' && leadOk) {
    score = Math.max(score, RELEVANCE_THRESHOLD);
    reason = 'commons category member';
  }
  const ok = leadOk && score >= RELEVANCE_THRESHOLD;
  return { score, ok, reason: ok ? reason : `missing ${lead}` };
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
      if (verdict && verdict.yes === false && !stockWithoutText) {
        return { ...candidate, score: check.score, relevant: false, reason: verdict.reason || 'grok rejected' };
      }
      const grokYes = verdict?.yes === true;
      if (!check.ok && !grokYes) return null;
      if (candidate.needsGrok && !grokYes) return null;
      return {
        ...candidate,
        score: check.score,
        relevant: true,
        reason: verdict?.reason || check.reason
      };
    }).filter((hit) => hit?.relevant && !taken.has(`${hit.provider}:${hit.id}`));
    options.sort((a, b) => Number(b.kind === 'video') - Number(a.kind === 'video') || b.score - a.score || Number(b.origin === 'category') - Number(a.origin === 'category'));
    if (!options[0]) continue;
    taken.add(`${options[0].provider}:${options[0].id}`);
    chosen.set(group.shot, options[0]);
  }
  return chosen;
}

export async function judgeRelevance(sceneText, entity, groups) {
  const rows = [];
  for (const group of groups) {
    (group.candidates || []).forEach((candidate, index) => {
      rows.push({ shot: group.shot, index, candidate });
    });
  }
  if (!rows.length || MOCK) return [];
  try {
    const out = await completeJSON(`
You check whether a stock photo or clip matches one scene. You only see text. No vision.
Entity: ${entity}
Scene: ${sceneText}
Answer yes only when the title, description, or categories show this is actually the entity, not a scan, a different town, or a generic object.
Candidates:
${rows.map((row) => `${row.shot}.${row.index} ${row.candidate.provider} query=${row.candidate.query || ''} ${[row.candidate.title, row.candidate.categories, row.candidate.description].filter(Boolean).join(' | ').slice(0, 280)}`).join('\n')}
Pexels and Pixabay rows often have no description. Answer yes for those when the query names the entity and the title does not name a different place.
Return JSON: {"answers":[{"shot":0,"index":0,"yes":true,"reason":"short reason"}]}
`.trim(), {
      maxTokens: 600,
      temperature: 0,
      mock: () => ({ answers: [] })
    });
    return Array.isArray(out.answers) ? out.answers : [];
  } catch (error) {
    console.warn(`[stock] relevance check failed (${error.message}) - using keyword overlap`);
    return [];
  }
}
