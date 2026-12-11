// Title rubric from the channel read: short titles underperform, a number
// and a concrete noun outperform, and Storytime should look like a quiz
// more often than a generic "Count ..." title.

const STOP = new Set('the a an of to in on and or is are was its it that this with for from by at as be you your why how what if than but'.split(' '));
const ABSTRACT = new Set('beauty chemistry emotion emotional price greatness influence bliss journey story tale moment world life love heart soul truth mystery magic wonder power effect impact thing things way ways'.split(' '));
const QUIZ = /\b(which|pick|guess|find)\b/i;

export function hasConcreteNoun(title) {
  const words = String(title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w));
  return words.some((w) => !ABSTRACT.has(w));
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

export function pickTitle(candidates, options) {
  const scored = (candidates || []).map((title) => scoreTitle(title, options)).filter((row) => row.title);
  scored.sort((a, b) => b.score - a.score || b.title.length - a.title.length);
  return { winner: scored[0] || null, scored };
}
