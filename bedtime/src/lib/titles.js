// Title rubric and metadata guards: short/vague/repetitive titles underperform,
// concrete nouns + numbers outperform, and Storytime prefers quiz framing over
// overusing "Count ...".

export const TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'for', 'to', 'of', 'in', 'on', 'at', 'by',
  'with', 'from', 'into', 'over', 'under', 'after', 'before', 'is', 'are', 'was',
  'were', 'be', 'been', 'being', 'how', 'why', 'what', 'when', 'where', 'this',
  'that', 'these', 'those', 'it', 'its', 'you', 'your', 'our', 'their', 'if', 'than', 'as'
]);

export const ABSTRACT_TITLE_WORDS = new Set([
  'beauty', 'chemistry', 'emotion', 'emotional', 'price', 'greatness', 'haunting',
  'influence', 'bliss', 'revolution', 'effect', 'impact', 'power', 'magic',
  'wonder', 'mystery', 'story', 'tale', 'journey', 'moment', 'world', 'life',
  'love', 'heart', 'soul', 'truth', 'reality', 'experience', 'feeling', 'side',
  'rise', 'fall', 'dark', 'hidden', 'secret', 'psychology', 'future', 'past',
  'legacy', 'culture', 'phenomenon', 'thing', 'things', 'way', 'ways'
]);

const QUIZ = /\b(which|pick|guess|find)\b/i;

export function fixAllCapsTitle(title) {
  const text = String(title || '');
  const letters = text.replace(/[^a-zA-Z]/g, '');
  const upperCount = (text.match(/[A-Z]/g) || []).length;
  if (letters.length > 0 && upperCount / letters.length > 0.6) {
    return text.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return text;
}

export function hasConcreteNoun(title) {
  const words = String(title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 3 && !TITLE_STOPWORDS.has(w));
  return words.some((w) => !ABSTRACT_TITLE_WORDS.has(w));
}

export function titleLooksVague(title) {
  if (!title) return true;
  const cleaned = String(title).replace(/[^a-zA-Z0-9\s'’]/g, ' ');
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length < 4) return true;
  if (/\d/.test(title)) return false;
  if (/['’]s\b/i.test(title)) return false;
  const contentWords = words.filter((w) => !TITLE_STOPWORDS.has(w.toLowerCase()));
  const concreteContent = contentWords.filter((w) => !ABSTRACT_TITLE_WORDS.has(w.toLowerCase()));
  return concreteContent.length < 2;
}

function normalizeForComparison(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !TITLE_STOPWORDS.has(w));
}

export function titleTooSimilar(candidate, recentTitles = []) {
  const candidateWords = new Set(normalizeForComparison(candidate));
  if (candidateWords.size === 0) return false;
  for (const recent of recentTitles) {
    const recentWords = new Set(normalizeForComparison(recent));
    if (recentWords.size === 0) continue;
    const shared = [...candidateWords].filter((w) => recentWords.has(w));
    const overlap = shared.length / Math.min(candidateWords.size, recentWords.size);
    if (shared.length >= 2 && overlap >= 0.6) return true;
  }
  return false;
}

export function scoreTitle(title, { baby = false, countShare = 0 } = {}) {
  const text = String(title || '').trim();
  let score = 0;
  const notes = [];
  if (text.length > 30) { score += 2; notes.push('over-30'); }
  else notes.push('short');
  if (/\d/.test(text)) { score += 2; notes.push('number'); }
  if (hasConcreteNoun(text)) { score += 2; notes.push('noun'); }
  if (baby) {
    if (/\d/.test(text) || QUIZ.test(text)) { score += 2; notes.push('quiz'); }
    if (text.includes('!')) { score += 1; notes.push('bang'); }
    if (countShare >= 0.4 && /\bcount/i.test(text)) { score -= 3; notes.push('count-cap'); }
  }
  return { title: text, score, notes };
}

export function pickTitle(candidates, { recentTitles = [], ...options } = {}) {
  const scored = (candidates || [])
    .map((title) => fixAllCapsTitle(String(title || '').trim()))
    .map((title) => scoreTitle(title, options))
    .filter((row) => row.title);
  scored.sort((a, b) => b.score - a.score || b.title.length - a.title.length);
  const clean = scored.find((row) => !titleTooSimilar(row.title, recentTitles) && !titleLooksVague(row.title));
  return { winner: clean || scored[0] || null, scored };
}
