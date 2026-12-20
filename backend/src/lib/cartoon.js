// Original cartoon cast for the toddler channel, drawn in code. There is no
// paid image model, and stock clip-art changed style every scene (the kids
// Shorts got 0-3 views each). Popular toddler Shorts use one recurring cast
// in a tiny problem-then-fix story, so the script describes each scene as a
// spec (place, who, mood, prop, count, caption) and this file draws it as
// SVG with sharp. Characters bob in a short clip so no shot is frozen.
//
// Everything here is original line art built from basic shapes. No emoji in
// rendered text (DejaVu Sans is the only font CI has).
import path from 'path';
import { availableParallelism } from 'os';
import sharp from 'sharp';
import { ffmpeg } from './ffmpeg.js';
import { planShots } from './freeVisuals.js';
import { mapLimit } from './retry.js';

export const CAST = {
  pip: 'Pip, a little toddler with a brown hair tuft, round face and yellow striped shirt',
  dot: 'Dot, a round green baby dinosaur with orange back spikes and yellow spots',
  toothy: 'Toothy, a smiling white tooth with little arms',
  bella: 'Bella, a white bunny with long pink ears and a pink bow',
  germ: 'Germy, a small fuzzy green germ, silly not scary'
};
export const MOODS = ['happy', 'sad', 'surprised', 'ouch', 'sleepy', 'excited'];
export const PLACES = ['park', 'bathroom', 'bedroom', 'kitchen', 'night', 'snow', 'beach', 'playroom'];
export const PROPS = [
  'none', 'toothbrush', 'toothpaste', 'soap', 'apple', 'banana', 'carrot', 'broccoli', 'icecream',
  'cookie', 'candy', 'bandage', 'ball', 'star', 'balloon', 'duck', 'cup', 'book', 'block', 'heart',
  'cake', 'present', 'shoe', 'umbrella'
];
export const COLORS = {
  red: '#ff4d4d', orange: '#ff9a2e', yellow: '#ffd23f', green: '#4cc76a', blue: '#3e8bff',
  purple: '#9b5cff', pink: '#ff7eb6', brown: '#a86b3c', white: '#ffffff', black: '#333333'
};

const INK = '#3a2a2a';
const pick = (value, list, fallback) => {
  const key = String(value || '').toLowerCase().trim();
  return list.includes(key) ? key : fallback;
};

// The model's spec is checked against the lists above. Anything it made up
// becomes the previous scene's value (or a safe default), never an error:
// a wrong prop is better than a failed run, and the caption still carries it.
export function normalizeCartoon(raw, previous = null) {
  const spec = raw && typeof raw === 'object' ? raw : {};
  const castIn = Array.isArray(spec.cast) ? spec.cast : [];
  const seen = new Set();
  const cast = [];
  for (const member of castIn) {
    const who = pick(member?.who ?? member, Object.keys(CAST), '');
    if (!who || seen.has(who)) continue;
    seen.add(who);
    cast.push({ who, mood: pick(member?.mood, MOODS, 'happy') });
    if (cast.length === 3) break;
  }
  if (!cast.length) cast.push(...(previous?.cast?.slice(0, 2) || [{ who: 'pip', mood: 'happy' }]));
  const count = Math.max(0, Math.min(10, Math.round(Number(spec.count) || 0)));
  const caption = String(spec.caption || '')
    .replace(/[^\p{L}\p{N}\s!?.,'-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 4)
    .join(' ')
    .slice(0, 24);
  return {
    place: pick(spec.place, PLACES, previous?.place || 'playroom'),
    cast,
    prop: pick(spec.prop, PROPS, 'none'),
    count: pick(spec.prop, PROPS, 'none') === 'none' ? 0 : count,
    color: pick(spec.color, Object.keys(COLORS), ''),
    caption
  };
}

// ---------- faces ----------

function face(cx, cy, r, mood, skin = '#ffd9b8') {
  const ex = r * 0.38;
  const ey = cy - r * 0.08;
  const er = r * 0.2;
  const parts = [];
  if (mood === 'sleepy') {
    parts.push(`<path d="M${cx - ex - er} ${ey} q${er} ${er * 0.9} ${er * 2} 0 M${cx + ex - er} ${ey} q${er} ${er * 0.9} ${er * 2} 0" stroke="${INK}" stroke-width="${r * 0.06}" fill="none" stroke-linecap="round"/>`);
  } else if (mood === 'ouch') {
    for (const side of [-1, 1]) {
      const x = cx + side * ex;
      parts.push(`<path d="M${x - er * 0.8 * side} ${ey - er * 0.7} L${x + er * 0.6 * side} ${ey} L${x - er * 0.8 * side} ${ey + er * 0.7}" stroke="${INK}" stroke-width="${r * 0.07}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
  } else {
    const big = mood === 'surprised' ? 1.25 : 1;
    for (const side of [-1, 1]) {
      const x = cx + side * ex;
      parts.push(`<ellipse cx="${x}" cy="${ey}" rx="${er * big}" ry="${er * 1.2 * big}" fill="#fff" stroke="${INK}" stroke-width="${r * 0.035}"/>`);
      parts.push(`<circle cx="${x + er * 0.15}" cy="${ey + er * 0.15}" r="${er * 0.62 * (mood === 'surprised' ? 0.8 : 1)}" fill="${INK}"/>`);
      parts.push(`<circle cx="${x + er * 0.35}" cy="${ey - er * 0.15}" r="${er * 0.22}" fill="#fff"/>`);
    }
    if (mood === 'sad') {
      parts.push(`<path d="M${cx - ex - er} ${ey - er * 1.7} l${er * 1.5} ${er * 0.5} M${cx + ex + er} ${ey - er * 1.7} l${-er * 1.5} ${er * 0.5}" stroke="${INK}" stroke-width="${r * 0.05}" stroke-linecap="round"/>`);
      parts.push(`<path d="M${cx + ex + er * 0.4} ${ey + er * 1.3} q${er * 0.5} ${er * 0.9} 0 ${er * 1.3} q${-er * 0.5} ${-er * 0.4} 0 ${-er * 1.3}z" fill="#7cc8ff"/>`);
    }
  }
  // cheeks
  parts.push(`<circle cx="${cx - r * 0.55}" cy="${cy + r * 0.22}" r="${r * 0.12}" fill="#ff9fb0" opacity="0.8"/>`);
  parts.push(`<circle cx="${cx + r * 0.55}" cy="${cy + r * 0.22}" r="${r * 0.12}" fill="#ff9fb0" opacity="0.8"/>`);
  const my = cy + r * 0.32;
  const mw = r * 0.3;
  if (mood === 'happy' || mood === 'excited') {
    parts.push(`<path d="M${cx - mw} ${my} Q${cx} ${my + mw * 1.4} ${cx + mw} ${my} Z" fill="#c2414b" stroke="${INK}" stroke-width="${r * 0.04}" stroke-linejoin="round"/>`);
    parts.push(`<path d="M${cx - mw * 0.45} ${my + mw * 0.55} Q${cx} ${my + mw * 0.3} ${cx + mw * 0.45} ${my + mw * 0.55}" fill="#ff8a95"/>`);
  } else if (mood === 'sad') {
    parts.push(`<path d="M${cx - mw * 0.8} ${my + mw * 0.6} Q${cx} ${my - mw * 0.2} ${cx + mw * 0.8} ${my + mw * 0.6}" stroke="${INK}" stroke-width="${r * 0.05}" fill="none" stroke-linecap="round"/>`);
  } else if (mood === 'surprised') {
    parts.push(`<ellipse cx="${cx}" cy="${my + mw * 0.3}" rx="${mw * 0.45}" ry="${mw * 0.6}" fill="#c2414b" stroke="${INK}" stroke-width="${r * 0.04}"/>`);
  } else if (mood === 'ouch') {
    parts.push(`<path d="M${cx - mw} ${my + mw * 0.3} l${mw * 0.5} ${-mw * 0.3} l${mw * 0.5} ${mw * 0.3} l${mw * 0.5} ${-mw * 0.3} l${mw * 0.5} ${mw * 0.3}" stroke="${INK}" stroke-width="${r * 0.05}" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`);
  } else {
    parts.push(`<path d="M${cx - mw * 0.5} ${my} Q${cx} ${my + mw * 0.5} ${cx + mw * 0.5} ${my}" stroke="${INK}" stroke-width="${r * 0.05}" fill="none" stroke-linecap="round"/>`);
  }
  return parts.join('');
}

// Extras around a head: pain zigzags, sparkles, sleepy z's.
function aura(cx, cy, r, mood) {
  if (mood === 'ouch') {
    return [-1, 1].map((s) => `<path d="M${cx + s * r * 1.1} ${cy - r * 0.9} l${s * r * 0.25} ${r * 0.15} l${-s * r * 0.15} ${r * 0.12} l${s * r * 0.3} ${r * 0.18}" stroke="#ff3b3b" stroke-width="${r * 0.08}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  }
  if (mood === 'excited' || mood === 'happy') {
    if (mood === 'happy') return '';
    return [[-1.2, -0.9], [1.25, -0.7], [1.0, -1.25]].map(([dx, dy], i) => star(cx + dx * r, cy + dy * r, r * (0.16 + i * 0.03), '#ffd23f')).join('');
  }
  if (mood === 'sleepy') {
    return `<text x="${cx + r * 0.9}" y="${cy - r * 0.9}" font-family="DejaVu Sans" font-weight="bold" font-size="${r * 0.5}" fill="#6f7bd9">z</text><text x="${cx + r * 1.2}" y="${cy - r * 1.3}" font-family="DejaVu Sans" font-weight="bold" font-size="${r * 0.38}" fill="#6f7bd9">z</text>`;
  }
  if (mood === 'surprised') {
    return `<text x="${cx + r * 0.95}" y="${cy - r * 0.8}" font-family="DejaVu Sans" font-weight="bold" font-size="${r * 0.7}" fill="#ff5a5a" stroke="${INK}" stroke-width="${r * 0.03}">!</text>`;
  }
  return '';
}

function star(cx, cy, r, fill) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 5 * i - Math.PI / 2;
    const rr = i % 2 ? r * 0.45 : r;
    pts.push(`${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}" stroke="${INK}" stroke-width="${Math.max(2, r * 0.08)}" stroke-linejoin="round"/>`;
}

// ---------- cast ----------
// Each character stands with its feet at (x, y); s is its scale (1 = ~420px tall).

function pip(x, y, s, mood) {
  const k = (v) => v * s;
  const hr = k(105);
  const hy = y - k(330);
  return `<g>
    <rect x="${x - k(48)}" y="${y - k(95)}" width="${k(40)}" height="${k(90)}" rx="${k(18)}" fill="#3e6fd8" stroke="${INK}" stroke-width="${k(5)}"/>
    <rect x="${x + k(8)}" y="${y - k(95)}" width="${k(40)}" height="${k(90)}" rx="${k(18)}" fill="#3e6fd8" stroke="${INK}" stroke-width="${k(5)}"/>
    <ellipse cx="${x - k(30)}" cy="${y - k(6)}" rx="${k(34)}" ry="${k(16)}" fill="#ff6b6b" stroke="${INK}" stroke-width="${k(5)}"/>
    <ellipse cx="${x + k(30)}" cy="${y - k(6)}" rx="${k(34)}" ry="${k(16)}" fill="#ff6b6b" stroke="${INK}" stroke-width="${k(5)}"/>
    <path d="M${x - k(70)} ${y - k(90)} Q${x - k(80)} ${y - k(230)} ${x} ${y - k(235)} Q${x + k(80)} ${y - k(230)} ${x + k(70)} ${y - k(90)} Z" fill="#ffd23f" stroke="${INK}" stroke-width="${k(6)}"/>
    <path d="M${x - k(74)} ${y - k(150)} H${x + k(74)} M${x - k(76)} ${y - k(120)} H${x + k(76)}" stroke="#ff9a2e" stroke-width="${k(12)}"/>
    <path d="M${x - k(68)} ${y - k(200)} Q${x - k(125)} ${y - k(170)} ${x - k(118)} ${y - k(120)}" stroke="#ffd9b8" stroke-width="${k(26)}" fill="none" stroke-linecap="round"/>
    <path d="M${x + k(68)} ${y - k(200)} Q${x + k(125)} ${y - k(170)} ${x + k(118)} ${y - k(120)}" stroke="#ffd9b8" stroke-width="${k(26)}" fill="none" stroke-linecap="round"/>
    <circle cx="${x}" cy="${hy}" r="${hr}" fill="#ffd9b8" stroke="${INK}" stroke-width="${k(6)}"/>
    <circle cx="${x - hr * 0.97}" cy="${hy + k(5)}" r="${k(20)}" fill="#ffd9b8" stroke="${INK}" stroke-width="${k(5)}"/>
    <circle cx="${x + hr * 0.97}" cy="${hy + k(5)}" r="${k(20)}" fill="#ffd9b8" stroke="${INK}" stroke-width="${k(5)}"/>
    <path d="M${x - k(30)} ${hy - hr * 0.92} q${k(10)} ${-k(55)} ${k(40)} ${-k(40)} q${-k(10)} ${k(15)} ${k(4)} ${k(36)} q${k(18)} ${-k(42)} ${k(46)} ${-k(20)} q${-k(30)} ${k(5)} ${-k(28)} ${k(30)}" fill="#8a5a2b" stroke="${INK}" stroke-width="${k(5)}" stroke-linejoin="round"/>
    ${face(x, hy, hr, mood)}
    ${aura(x, hy, hr, mood)}
  </g>`;
}

function dot(x, y, s, mood) {
  const k = (v) => v * s;
  const hr = k(95);
  const hy = y - k(300);
  const spikes = [0, 1, 2, 3].map((i) => {
    const sx = x + k(70) + i * k(18);
    const sy = y - k(250) + i * k(55);
    return `<path d="M${sx} ${sy} l${k(46)} ${k(10)} l${-k(28)} ${k(38)} z" fill="#ff9a2e" stroke="${INK}" stroke-width="${k(5)}" stroke-linejoin="round"/>`;
  }).join('');
  return `<g>
    <path d="M${x + k(60)} ${y - k(60)} Q${x + k(190)} ${y - k(40)} ${x + k(210)} ${y - k(120)} Q${x + k(150)} ${y - k(90)} ${x + k(70)} ${y - k(120)} Z" fill="#4cc76a" stroke="${INK}" stroke-width="${k(6)}" stroke-linejoin="round"/>
    ${spikes}
    <ellipse cx="${x}" cy="${y - k(120)}" rx="${k(105)}" ry="${k(120)}" fill="#4cc76a" stroke="${INK}" stroke-width="${k(6)}"/>
    <ellipse cx="${x}" cy="${y - k(105)}" rx="${k(62)}" ry="${k(85)}" fill="#c9f29b"/>
    <circle cx="${x - k(70)}" cy="${y - k(170)}" r="${k(12)}" fill="#ffd23f"/><circle cx="${x + k(72)}" cy="${y - k(80)}" r="${k(14)}" fill="#ffd23f"/>
    <ellipse cx="${x - k(55)}" cy="${y - k(8)}" rx="${k(38)}" ry="${k(20)}" fill="#3fae5c" stroke="${INK}" stroke-width="${k(5)}"/>
    <ellipse cx="${x + k(55)}" cy="${y - k(8)}" rx="${k(38)}" ry="${k(20)}" fill="#3fae5c" stroke="${INK}" stroke-width="${k(5)}"/>
    <path d="M${x - k(85)} ${y - k(170)} q${-k(40)} ${k(10)} ${-k(45)} ${k(40)}" stroke="#4cc76a" stroke-width="${k(22)}" fill="none" stroke-linecap="round"/>
    <path d="M${x + k(85)} ${y - k(170)} q${k(40)} ${k(10)} ${k(45)} ${k(40)}" stroke="#4cc76a" stroke-width="${k(22)}" fill="none" stroke-linecap="round"/>
    <circle cx="${x}" cy="${hy}" r="${hr}" fill="#4cc76a" stroke="${INK}" stroke-width="${k(6)}"/>
    <circle cx="${x - k(40)}" cy="${hy - hr * 0.95}" r="${k(14)}" fill="#ff9a2e" stroke="${INK}" stroke-width="${k(4)}"/>
    <circle cx="${x + k(10)}" cy="${hy - hr * 1.02}" r="${k(16)}" fill="#ff9a2e" stroke="${INK}" stroke-width="${k(4)}"/>
    ${face(x, hy, hr, mood)}
    ${aura(x, hy, hr, mood)}
  </g>`;
}

function toothy(x, y, s, mood) {
  const k = (v) => v * s;
  const top = y - k(330);
  const r = k(110);
  return `<g>
    <path d="M${x - k(52)} ${y - k(70)} q${-k(10)} ${k(60)} ${k(30)} ${k(62)}" stroke="#3e8bff" stroke-width="${k(20)}" fill="none" stroke-linecap="round"/>
    <path d="M${x + k(52)} ${y - k(70)} q${k(10)} ${k(60)} ${-k(30)} ${k(62)}" stroke="#3e8bff" stroke-width="${k(20)}" fill="none" stroke-linecap="round"/>
    <path d="M${x - k(130)} ${top + k(40)}
      C${x - k(140)} ${top - k(30)} ${x - k(50)} ${top - k(40)} ${x} ${top + k(5)}
      C${x + k(50)} ${top - k(40)} ${x + k(140)} ${top - k(30)} ${x + k(130)} ${top + k(40)}
      C${x + k(125)} ${top + k(150)} ${x + k(95)} ${top + k(180)} ${x + k(85)} ${y - k(60)}
      C${x + k(80)} ${y - k(20)} ${x + k(30)} ${y - k(20)} ${x + k(20)} ${y - k(100)}
      Q${x} ${y - k(130)} ${x - k(20)} ${y - k(100)}
      C${x - k(30)} ${y - k(20)} ${x - k(80)} ${y - k(20)} ${x - k(85)} ${y - k(60)}
      C${x - k(95)} ${top + k(180)} ${x - k(125)} ${top + k(150)} ${x - k(130)} ${top + k(40)} Z"
      fill="#ffffff" stroke="${INK}" stroke-width="${k(7)}" stroke-linejoin="round"/>
    <path d="M${x - k(95)} ${top + k(30)} q${k(10)} ${-k(30)} ${k(45)} ${-k(25)}" stroke="#d8ecff" stroke-width="${k(14)}" fill="none" stroke-linecap="round"/>
    <path d="M${x - k(120)} ${top + k(130)} q${-k(55)} ${k(10)} ${-k(55)} ${k(60)}" stroke="#ffffff" stroke-width="${k(20)}" fill="none" stroke-linecap="round"/>
    <path d="M${x + k(120)} ${top + k(130)} q${k(55)} ${k(10)} ${k(55)} ${k(60)}" stroke="#ffffff" stroke-width="${k(20)}" fill="none" stroke-linecap="round"/>
    ${face(x, top + k(120), r * 0.85, mood)}
    ${aura(x, top + k(110), r, mood)}
  </g>`;
}

function bella(x, y, s, mood) {
  const k = (v) => v * s;
  const hr = k(95);
  const hy = y - k(300);
  return `<g>
    <ellipse cx="${x - k(42)}" cy="${hy - k(160)}" rx="${k(30)}" ry="${k(95)}" fill="#ffffff" stroke="${INK}" stroke-width="${k(6)}" transform="rotate(-10 ${x - k(42)} ${hy - k(160)})"/>
    <ellipse cx="${x - k(42)}" cy="${hy - k(160)}" rx="${k(14)}" ry="${k(70)}" fill="#ffb3cf" transform="rotate(-10 ${x - k(42)} ${hy - k(160)})"/>
    <ellipse cx="${x + k(42)}" cy="${hy - k(160)}" rx="${k(30)}" ry="${k(95)}" fill="#ffffff" stroke="${INK}" stroke-width="${k(6)}" transform="rotate(12 ${x + k(42)} ${hy - k(160)})"/>
    <ellipse cx="${x + k(42)}" cy="${hy - k(160)}" rx="${k(14)}" ry="${k(70)}" fill="#ffb3cf" transform="rotate(12 ${x + k(42)} ${hy - k(160)})"/>
    <ellipse cx="${x}" cy="${y - k(110)}" rx="${k(85)}" ry="${k(110)}" fill="#ff9ccc" stroke="${INK}" stroke-width="${k(6)}"/>
    <ellipse cx="${x}" cy="${y - k(100)}" rx="${k(50)}" ry="${k(70)}" fill="#ffffff"/>
    <ellipse cx="${x - k(45)}" cy="${y - k(8)}" rx="${k(36)}" ry="${k(18)}" fill="#ffffff" stroke="${INK}" stroke-width="${k(5)}"/>
    <ellipse cx="${x + k(45)}" cy="${y - k(8)}" rx="${k(36)}" ry="${k(18)}" fill="#ffffff" stroke="${INK}" stroke-width="${k(5)}"/>
    <circle cx="${x}" cy="${hy}" r="${hr}" fill="#ffffff" stroke="${INK}" stroke-width="${k(6)}"/>
    <path d="M${x + k(30)} ${hy - hr * 0.95} l${k(45)} ${-k(25)} l${-k(5)} ${k(50)} z M${x + k(30)} ${hy - hr * 0.95} l${-k(45)} ${-k(25)} l${k(5)} ${k(50)} z" fill="#ff5fa2" stroke="${INK}" stroke-width="${k(4)}" stroke-linejoin="round"/>
    ${face(x, hy, hr, mood)}
    <ellipse cx="${x}" cy="${hy + hr * 0.16}" rx="${k(12)}" ry="${k(8)}" fill="#ff7eb6"/>
    ${aura(x, hy, hr, mood)}
  </g>`;
}

function germ(x, y, s, mood) {
  const k = (v) => v * s;
  const r = k(95);
  const cy = y - k(200);
  const spikes = Array.from({ length: 12 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 12;
    const x1 = x + Math.cos(a) * r * 0.95;
    const y1 = cy + Math.sin(a) * r * 0.95;
    const x2 = x + Math.cos(a) * r * 1.3;
    const y2 = cy + Math.sin(a) * r * 1.3;
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#2f9a4a" stroke-width="${k(10)}" stroke-linecap="round"/><circle cx="${x2}" cy="${y2}" r="${k(10)}" fill="#9be15d" stroke="${INK}" stroke-width="${k(3)}"/>`;
  }).join('');
  const m = mood === 'happy' || mood === 'excited' ? 'excited' : mood;
  return `<g>${spikes}
    <circle cx="${x}" cy="${cy}" r="${r}" fill="#7bd651" stroke="${INK}" stroke-width="${k(6)}"/>
    <circle cx="${x - k(40)}" cy="${cy + k(45)}" r="${k(10)}" fill="#5bbf3a"/><circle cx="${x + k(50)}" cy="${cy - k(50)}" r="${k(12)}" fill="#5bbf3a"/>
    ${face(x, cy, r * 0.9, m === 'excited' ? 'happy' : m)}
  </g>`;
}

const DRAW = { pip, dot, toothy, bella, germ };

// ---------- props (drawn in a box of size z centred on cx, cy) ----------

function prop(name, cx, cy, z, color) {
  const c = color ? COLORS[color] : null;
  const sw = Math.max(3, z * 0.035);
  const st = `stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round"`;
  const h = z / 2;
  switch (name) {
    case 'toothbrush':
      return `<g transform="rotate(-30 ${cx} ${cy})"><rect x="${cx - h * 0.95}" y="${cy - z * 0.07}" width="${z * 0.75}" height="${z * 0.14}" rx="${z * 0.07}" fill="${c || '#3e8bff'}" ${st}/>
        <rect x="${cx + z * 0.25}" y="${cy - z * 0.09}" width="${z * 0.25}" height="${z * 0.18}" rx="${z * 0.03}" fill="#fff" ${st}/>
        ${[0, 1, 2, 3].map((i) => `<line x1="${cx + z * 0.28 + i * z * 0.06}" y1="${cy - z * 0.09}" x2="${cx + z * 0.28 + i * z * 0.06}" y2="${cy - z * 0.22}" stroke="#7cc8ff" stroke-width="${sw * 1.3}" stroke-linecap="round"/>`).join('')}</g>`;
    case 'toothpaste':
      return `<g transform="rotate(-15 ${cx} ${cy})"><path d="M${cx - h * 0.8} ${cy - z * 0.18} L${cx + h * 0.5} ${cy - z * 0.12} L${cx + h * 0.5} ${cy + z * 0.12} L${cx - h * 0.8} ${cy + z * 0.18} Z" fill="#fff" ${st}/>
        <rect x="${cx + h * 0.5}" y="${cy - z * 0.07}" width="${z * 0.16}" height="${z * 0.14}" fill="${c || '#ff4d4d'}" ${st}/>
        <path d="M${cx - h * 0.4} ${cy - z * 0.08} H${cx + h * 0.2}" stroke="${c || '#3e8bff'}" stroke-width="${z * 0.08}" stroke-linecap="round"/></g>`;
    case 'soap':
      return `<g><rect x="${cx - h * 0.8}" y="${cy - z * 0.2}" width="${z * 0.8}" height="${z * 0.45}" rx="${z * 0.14}" fill="${c || '#ff9ccc'}" ${st}/>
        ${[[-0.55, -0.4, 0.16], [0.1, -0.5, 0.12], [0.6, -0.3, 0.1], [0.35, -0.7, 0.08]].map(([dx, dy, r]) => `<circle cx="${cx + dx * h}" cy="${cy + dy * h}" r="${r * z}" fill="#e6f6ff" stroke="#8fd3ff" stroke-width="${sw}"/>`).join('')}</g>`;
    case 'apple':
      return `<g><path d="M${cx} ${cy - z * 0.25} C${cx - z * 0.55} ${cy - z * 0.45} ${cx - z * 0.55} ${cy + z * 0.45} ${cx} ${cy + z * 0.38} C${cx + z * 0.55} ${cy + z * 0.45} ${cx + z * 0.55} ${cy - z * 0.45} ${cx} ${cy - z * 0.25} Z" fill="${c || '#ff4d4d'}" ${st}/>
        <path d="M${cx} ${cy - z * 0.25} q${z * 0.02} ${-z * 0.12} ${z * 0.08} ${-z * 0.18}" stroke="#7a4a20" stroke-width="${sw * 1.6}" fill="none" stroke-linecap="round"/>
        <path d="M${cx + z * 0.05} ${cy - z * 0.32} q${z * 0.2} ${-z * 0.12} ${z * 0.25} ${z * 0.02} q${-z * 0.15} ${z * 0.08} ${-z * 0.25} ${-z * 0.02}" fill="#4cc76a" ${st}/>
        <ellipse cx="${cx - z * 0.17}" cy="${cy - z * 0.08}" rx="${z * 0.05}" ry="${z * 0.09}" fill="#fff" opacity="0.7"/></g>`;
    case 'banana':
      return `<path d="M${cx - h * 0.9} ${cy - z * 0.2} Q${cx - h * 0.6} ${cy + z * 0.4} ${cx + h * 0.9} ${cy - z * 0.05} Q${cx - h * 0.2} ${cy + z * 0.12} ${cx - h * 0.7} ${cy - z * 0.28} Z" fill="${c || '#ffd23f'}" ${st}/>`;
    case 'carrot':
      return `<g transform="rotate(25 ${cx} ${cy})"><path d="M${cx - z * 0.14} ${cy - z * 0.25} L${cx + z * 0.14} ${cy - z * 0.25} L${cx} ${cy + z * 0.45} Z" fill="${c || '#ff9a2e'}" ${st}/>
        <path d="M${cx} ${cy - z * 0.25} l${-z * 0.12} ${-z * 0.2} M${cx} ${cy - z * 0.25} l0 ${-z * 0.24} M${cx} ${cy - z * 0.25} l${z * 0.12} ${-z * 0.2}" stroke="#4cc76a" stroke-width="${sw * 2.2}" stroke-linecap="round"/></g>`;
    case 'broccoli':
      return `<g><rect x="${cx - z * 0.07}" y="${cy}" width="${z * 0.14}" height="${z * 0.38}" rx="${z * 0.05}" fill="#a6e07a" ${st}/>
        ${[[-0.18, -0.02], [0.18, -0.02], [0, -0.15], [-0.22, -0.2], [0.22, -0.2]].map(([dx, dy]) => `<circle cx="${cx + dx * z}" cy="${cy + dy * z}" r="${z * 0.15}" fill="${c || '#2f9a4a'}" ${st}/>`).join('')}</g>`;
    case 'icecream':
      return `<g><path d="M${cx - z * 0.2} ${cy} L${cx + z * 0.2} ${cy} L${cx} ${cy + z * 0.48} Z" fill="#e8b067" ${st}/>
        <circle cx="${cx}" cy="${cy - z * 0.08}" r="${z * 0.22}" fill="${c || '#ff9ccc'}" ${st}/>
        <circle cx="${cx}" cy="${cy - z * 0.32}" r="${z * 0.06}" fill="#ff4d4d" ${st}/></g>`;
    case 'cookie':
      return `<g><circle cx="${cx}" cy="${cy}" r="${z * 0.36}" fill="#e3a857" ${st}/>${[[-0.15, -0.12], [0.12, -0.18], [0.05, 0.1], [-0.12, 0.15], [0.2, 0.08]].map(([dx, dy]) => `<circle cx="${cx + dx * z}" cy="${cy + dy * z}" r="${z * 0.04}" fill="#5a3415"/>`).join('')}</g>`;
    case 'candy':
      return `<g><path d="M${cx - z * 0.2} ${cy} l${-z * 0.22} ${-z * 0.15} l0 ${z * 0.3} Z M${cx + z * 0.2} ${cy} l${z * 0.22} ${-z * 0.15} l0 ${z * 0.3} Z" fill="${c || '#ff7eb6'}" ${st}/><circle cx="${cx}" cy="${cy}" r="${z * 0.2}" fill="${c || '#ff7eb6'}" ${st}/><path d="M${cx - z * 0.12} ${cy - z * 0.1} q${z * 0.12} ${z * 0.2} ${z * 0.24} 0" stroke="#fff" stroke-width="${sw * 1.5}" fill="none"/></g>`;
    case 'bandage':
      return `<g transform="rotate(-20 ${cx} ${cy})"><rect x="${cx - h * 0.9}" y="${cy - z * 0.13}" width="${z * 0.9}" height="${z * 0.26}" rx="${z * 0.13}" fill="${c || '#f2c49b'}" ${st}/><rect x="${cx - z * 0.14}" y="${cy - z * 0.11}" width="${z * 0.28}" height="${z * 0.22}" fill="#fbe3cb"/>${[[-0.06, -0.04], [0.06, -0.04], [-0.06, 0.05], [0.06, 0.05]].map(([dx, dy]) => `<circle cx="${cx + dx * z}" cy="${cy + dy * z}" r="${z * 0.015}" fill="#c99a70"/>`).join('')}</g>`;
    case 'ball':
      return `<g><circle cx="${cx}" cy="${cy}" r="${z * 0.36}" fill="${c || '#ff4d4d'}" ${st}/><path d="M${cx - z * 0.36} ${cy} Q${cx} ${cy + z * 0.2} ${cx + z * 0.36} ${cy}" stroke="#fff" stroke-width="${z * 0.07}" fill="none"/><ellipse cx="${cx - z * 0.12}" cy="${cy - z * 0.16}" rx="${z * 0.07}" ry="${z * 0.05}" fill="#fff" opacity="0.7"/></g>`;
    case 'star':
      return star(cx, cy, z * 0.4, c || '#ffd23f');
    case 'balloon':
      return `<g><path d="M${cx} ${cy + z * 0.22} q${-z * 0.08} ${z * 0.15} ${z * 0.03} ${z * 0.3}" stroke="${INK}" stroke-width="${sw}" fill="none"/><ellipse cx="${cx}" cy="${cy - z * 0.05}" rx="${z * 0.26}" ry="${z * 0.32}" fill="${c || '#3e8bff'}" ${st}/><path d="M${cx - z * 0.04} ${cy + z * 0.27} h${z * 0.08} l${-z * 0.04} ${-z * 0.06} z" fill="${c || '#3e8bff'}" ${st}/><ellipse cx="${cx - z * 0.1}" cy="${cy - z * 0.17}" rx="${z * 0.05}" ry="${z * 0.09}" fill="#fff" opacity="0.6"/></g>`;
    case 'duck':
      return `<g><ellipse cx="${cx}" cy="${cy + z * 0.12}" rx="${z * 0.36}" ry="${z * 0.22}" fill="${c || '#ffd23f'}" ${st}/><circle cx="${cx - z * 0.14}" cy="${cy - z * 0.15}" r="${z * 0.17}" fill="${c || '#ffd23f'}" ${st}/><path d="M${cx - z * 0.3} ${cy - z * 0.15} l${-z * 0.15} ${z * 0.04} l${z * 0.15} ${z * 0.06} z" fill="#ff9a2e" ${st}/><circle cx="${cx - z * 0.17}" cy="${cy - z * 0.2}" r="${z * 0.03}" fill="${INK}"/></g>`;
    case 'cup':
      return `<g><path d="M${cx - z * 0.25} ${cy - z * 0.3} L${cx + z * 0.25} ${cy - z * 0.3} L${cx + z * 0.2} ${cy + z * 0.35} L${cx - z * 0.2} ${cy + z * 0.35} Z" fill="#e6f6ff" ${st}/><path d="M${cx - z * 0.235} ${cy - z * 0.12} L${cx + z * 0.235} ${cy - z * 0.12} L${cx + z * 0.2} ${cy + z * 0.33} L${cx - z * 0.2} ${cy + z * 0.33} Z" fill="${c || '#7cc8ff'}"/></g>`;
    case 'book':
      return `<g><path d="M${cx} ${cy - z * 0.22} Q${cx - z * 0.2} ${cy - z * 0.32} ${cx - z * 0.42} ${cy - z * 0.24} L${cx - z * 0.42} ${cy + z * 0.28} Q${cx - z * 0.2} ${cy + z * 0.2} ${cx} ${cy + z * 0.3} Q${cx + z * 0.2} ${cy + z * 0.2} ${cx + z * 0.42} ${cy + z * 0.28} L${cx + z * 0.42} ${cy - z * 0.24} Q${cx + z * 0.2} ${cy - z * 0.32} ${cx} ${cy - z * 0.22} Z" fill="#fff" ${st}/><path d="M${cx} ${cy - z * 0.22} V${cy + z * 0.3}" stroke="${c || '#3e8bff'}" stroke-width="${sw * 2}"/></g>`;
    case 'block':
      return `<g><rect x="${cx - z * 0.3}" y="${cy - z * 0.3}" width="${z * 0.6}" height="${z * 0.6}" rx="${z * 0.06}" fill="${c || '#3e8bff'}" ${st}/><rect x="${cx - z * 0.2}" y="${cy - z * 0.2}" width="${z * 0.4}" height="${z * 0.4}" rx="${z * 0.04}" fill="#fff" opacity="0.35"/></g>`;
    case 'heart':
      return `<path d="M${cx} ${cy + z * 0.35} C${cx - z * 0.6} ${cy - z * 0.05} ${cx - z * 0.3} ${cy - z * 0.5} ${cx} ${cy - z * 0.18} C${cx + z * 0.3} ${cy - z * 0.5} ${cx + z * 0.6} ${cy - z * 0.05} ${cx} ${cy + z * 0.35} Z" fill="${c || '#ff4d6d'}" ${st}/>`;
    case 'cake':
      return `<g><rect x="${cx - z * 0.35}" y="${cy - z * 0.05}" width="${z * 0.7}" height="${z * 0.35}" rx="${z * 0.05}" fill="#f7d9a8" ${st}/><path d="M${cx - z * 0.35} ${cy + z * 0.02} q${z * 0.12} ${z * 0.12} ${z * 0.23} 0 q${z * 0.12} ${z * 0.12} ${z * 0.24} 0 q${z * 0.12} ${z * 0.12} ${z * 0.23} 0 V${cy - z * 0.05} H${cx - z * 0.35} Z" fill="${c || '#ff9ccc'}" ${st}/><rect x="${cx - z * 0.03}" y="${cy - z * 0.28}" width="${z * 0.06}" height="${z * 0.22}" fill="#7cc8ff" ${st}/><path d="M${cx} ${cy - z * 0.42} q${z * 0.06} ${z * 0.08} 0 ${z * 0.13} q${-z * 0.06} ${-z * 0.05} 0 ${-z * 0.13}" fill="#ffb000"/></g>`;
    case 'present':
      return `<g><rect x="${cx - z * 0.32}" y="${cy - z * 0.18}" width="${z * 0.64}" height="${z * 0.5}" rx="${z * 0.04}" fill="${c || '#9b5cff'}" ${st}/><rect x="${cx - z * 0.06}" y="${cy - z * 0.18}" width="${z * 0.12}" height="${z * 0.5}" fill="#ffd23f"/><path d="M${cx} ${cy - z * 0.18} q${-z * 0.25} ${-z * 0.22} ${-z * 0.2} 0 M${cx} ${cy - z * 0.18} q${z * 0.25} ${-z * 0.22} ${z * 0.2} 0" stroke="#ffd23f" stroke-width="${sw * 2.2}" fill="none"/></g>`;
    case 'shoe':
      return `<path d="M${cx - z * 0.4} ${cy + z * 0.2} L${cx - z * 0.38} ${cy - z * 0.15} L${cx - z * 0.1} ${cy - z * 0.15} Q${cx} ${cy + z * 0.02} ${cx + z * 0.3} ${cy + z * 0.04} Q${cx + z * 0.42} ${cy + z * 0.1} ${cx + z * 0.4} ${cy + z * 0.2} Z" fill="${c || '#ff4d4d'}" ${st}/>`;
    case 'umbrella':
      return `<g><path d="M${cx - z * 0.42} ${cy} Q${cx} ${cy - z * 0.55} ${cx + z * 0.42} ${cy} Z" fill="${c || '#ff4d4d'}" ${st}/><path d="M${cx} ${cy} V${cy + z * 0.35} q0 ${z * 0.1} ${-z * 0.1} ${z * 0.1}" stroke="${INK}" stroke-width="${sw * 1.6}" fill="none" stroke-linecap="round"/></g>`;
    default:
      return '';
  }
}

// ---------- places ----------

function cloud(x, y, s) {
  return `<g fill="#ffffff" opacity="0.95"><circle cx="${x}" cy="${y}" r="${40 * s}"/><circle cx="${x + 45 * s}" cy="${y - 20 * s}" r="${50 * s}"/><circle cx="${x + 95 * s}" cy="${y}" r="${40 * s}"/><rect x="${x}" y="${y - 5 * s}" width="${95 * s}" height="${45 * s}"/></g>`;
}

function place(name, w, h, floor) {
  const sky = (top, bottom) => `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#sky)"/>`;
  const u = Math.min(w, h) / 1080;
  switch (name) {
    case 'park':
      return `${sky('#7fd3ff', '#d9f3ff')}<circle cx="${w * 0.82}" cy="${h * 0.1}" r="${90 * u}" fill="#ffe066"/>${cloud(w * 0.1, h * 0.12, u * 1.2)}${cloud(w * 0.55, h * 0.2, u)}
        <ellipse cx="${w * 0.2}" cy="${floor}" rx="${w * 0.5}" ry="${h * 0.12}" fill="#8fdc6e"/><ellipse cx="${w * 0.85}" cy="${floor + 10 * u}" rx="${w * 0.5}" ry="${h * 0.1}" fill="#7bd05c"/>
        <rect x="${w * 0.84}" y="${floor - 330 * u}" width="${40 * u}" height="${330 * u}" fill="#a86b3c"/><circle cx="${w * 0.86}" cy="${floor - 360 * u}" r="${130 * u}" fill="#4cbf5a"/>
        <rect y="${floor}" width="${w}" height="${h - floor}" fill="#6cc24a"/>${[0.1, 0.3, 0.55, 0.75, 0.92].map((f) => `<circle cx="${w * f}" cy="${floor + (h - floor) * 0.45}" r="${12 * u}" fill="#ff7eb6"/><circle cx="${w * f}" cy="${floor + (h - floor) * 0.45}" r="${5 * u}" fill="#ffd23f"/>`).join('')}`;
    case 'bathroom':
      return `<rect width="${w}" height="${h}" fill="#c9ecff"/>${Array.from({ length: Math.ceil(w / (90 * u)) + 1 }, (_, i) => `<line x1="${i * 90 * u}" y1="0" x2="${i * 90 * u}" y2="${floor}" stroke="#ffffff" stroke-width="${4 * u}"/>`).join('')}${Array.from({ length: Math.ceil(floor / (90 * u)) }, (_, i) => `<line x1="0" y1="${i * 90 * u}" x2="${w}" y2="${i * 90 * u}" stroke="#ffffff" stroke-width="${4 * u}"/>`).join('')}
        <rect x="${w * 0.6}" y="${floor - 620 * u}" width="${300 * u}" height="${240 * u}" rx="${30 * u}" fill="#e8f7ff" stroke="#8a9bb0" stroke-width="${10 * u}"/>
        <rect x="${w * 0.58}" y="${floor - 300 * u}" width="${340 * u}" height="${70 * u}" rx="${20 * u}" fill="#ffffff" stroke="#8a9bb0" stroke-width="${8 * u}"/><rect x="${w * 0.6 + 140 * u}" y="${floor - 330 * u}" width="${20 * u}" height="${40 * u}" fill="#b0bccc"/>
        <rect x="${w * 0.62}" y="${floor - 230 * u}" width="${260 * u}" height="${230 * u}" fill="#ffffff" stroke="#8a9bb0" stroke-width="${8 * u}"/>
        <rect y="${floor}" width="${w}" height="${h - floor}" fill="#8ed1f0"/>`;
    case 'bedroom':
      return `<rect width="${w}" height="${h}" fill="#ffe3ef"/><rect y="${floor}" width="${w}" height="${h - floor}" fill="#d9a877"/>
        <rect x="${w * 0.08}" y="${h * 0.12}" width="${260 * u}" height="${260 * u}" rx="${20 * u}" fill="#2d3a7a" stroke="#ffffff" stroke-width="${14 * u}"/><circle cx="${w * 0.08 + 170 * u}" cy="${h * 0.12 + 90 * u}" r="${45 * u}" fill="#fff6b0"/>${star(w * 0.08 + 70 * u, h * 0.12 + 170 * u, 18 * u, '#fff6b0')}
        <rect x="${w * 0.55}" y="${floor - 200 * u}" width="${w * 0.5}" height="${150 * u}" rx="${30 * u}" fill="#7cc8ff" stroke="${INK}" stroke-width="${6 * u}"/><rect x="${w * 0.55}" y="${floor - 330 * u}" width="${40 * u}" height="${330 * u}" fill="#a86b3c"/><ellipse cx="${w * 0.66}" cy="${floor - 210 * u}" rx="${80 * u}" ry="${35 * u}" fill="#ffffff" stroke="${INK}" stroke-width="${5 * u}"/>`;
    case 'kitchen':
      return `<rect width="${w}" height="${h}" fill="#fff3c9"/>${Array.from({ length: Math.ceil(w / (60 * u)) }, (_, i) => `<rect x="${i * 60 * u}" y="${floor - 420 * u}" width="${30 * u}" height="${30 * u}" fill="${i % 2 ? '#ffd56b' : '#fff3c9'}"/>`).join('')}
        <rect x="0" y="0" width="${w}" height="${150 * u}" fill="#7fc7a0" stroke="${INK}" stroke-width="${5 * u}"/>${[0.2, 0.5, 0.8].map((f) => `<circle cx="${w * f}" cy="${115 * u}" r="${10 * u}" fill="${INK}"/>`).join('')}
        <rect x="0" y="${floor - 380 * u}" width="${w}" height="${50 * u}" fill="#e0b080" stroke="${INK}" stroke-width="${5 * u}"/><rect y="${floor - 330 * u}" width="${w}" height="${330 * u}" fill="#7fc7a0" opacity="0.6"/>
        <rect y="${floor}" width="${w}" height="${h - floor}" fill="#f2c98f"/>${Array.from({ length: Math.ceil(w / (120 * u)) }, (_, i) => `<rect x="${i * 120 * u}" y="${floor}" width="${60 * u}" height="${h - floor}" fill="#e8b878"/>`).join('')}`;
    case 'night':
      return `${sky('#1d2a6b', '#4b4fa8')}<circle cx="${w * 0.78}" cy="${h * 0.12}" r="${90 * u}" fill="#fff6b0"/><circle cx="${w * 0.78 + 35 * u}" cy="${h * 0.12 - 20 * u}" r="${80 * u}" fill="#27357c"/>
        ${[[0.1, 0.08], [0.3, 0.15], [0.5, 0.06], [0.2, 0.3], [0.6, 0.25], [0.9, 0.35], [0.4, 0.4]].map(([fx, fy], i) => star(w * fx, h * fy, (14 + (i % 3) * 6) * u, '#fff6b0')).join('')}
        <ellipse cx="${w * 0.5}" cy="${floor + 20 * u}" rx="${w * 0.8}" ry="${h * 0.1}" fill="#3a5a8a"/><rect y="${floor}" width="${w}" height="${h - floor}" fill="#2f4d73"/>`;
    case 'snow':
      return `${sky('#a9dcff', '#eef8ff')}${cloud(w * 0.15, h * 0.1, u)}${cloud(w * 0.6, h * 0.16, u * 1.2)}
        ${Array.from({ length: 28 }, (_, i) => `<circle cx="${(i * 137) % w}" cy="${((i * 251) % Math.round(floor * 0.9))}" r="${(6 + (i % 4) * 3) * u}" fill="#ffffff"/>`).join('')}
        <path d="M${w * 0.7} ${floor} L${w * 0.82} ${floor - 300 * u} L${w * 0.94} ${floor} Z" fill="#2f9a4a"/><path d="M${w * 0.74} ${floor - 120 * u} L${w * 0.82} ${floor - 380 * u} L${w * 0.9} ${floor - 120 * u} Z" fill="#3cb058"/>
        <rect y="${floor}" width="${w}" height="${h - floor}" fill="#ffffff"/><ellipse cx="${w * 0.3}" cy="${floor}" rx="${w * 0.45}" ry="${50 * u}" fill="#ffffff"/>`;
    case 'beach':
      return `${sky('#6fd0ff', '#d6f4ff')}<circle cx="${w * 0.2}" cy="${h * 0.1}" r="${85 * u}" fill="#ffe066"/>${cloud(w * 0.55, h * 0.12, u)}
        <rect y="${floor - 200 * u}" width="${w}" height="${200 * u}" fill="#3ab0e8"/><path d="M0 ${floor - 200 * u} ${Array.from({ length: 12 }, (_, i) => `q${w / 24} ${-20 * u} ${w / 12} 0`).join(' ')}" stroke="#ffffff" stroke-width="${8 * u}" fill="none"/>
        <rect y="${floor - 10 * u}" width="${w}" height="${h - floor + 10 * u}" fill="#ffe0a3"/>`;
    default: // playroom
      return `<rect width="${w}" height="${h}" fill="#e6e0ff"/>${Array.from({ length: 8 }, (_, i) => `<circle cx="${(i * 173) % w}" cy="${(i * 211) % Math.round(floor * 0.8)}" r="${18 * u}" fill="#ffffff" opacity="0.6"/>`).join('')}
        <path d="M0 ${h * 0.08} ${Array.from({ length: 8 }, (_, i) => `L${(i + 0.5) * w / 8} ${h * 0.08 + 60 * u} L${(i + 1) * w / 8} ${h * 0.08}`).join(' ')}" fill="none" stroke="#ff9ccc" stroke-width="${6 * u}"/>${Array.from({ length: 8 }, (_, i) => `<path d="M${i * w / 8 + 20 * u} ${h * 0.08 + 8 * u} l${w / 16 - 20 * u} ${45 * u} l${w / 16 - 20 * u} ${-45 * u} z" fill="${['#ff4d4d', '#ffd23f', '#4cc76a', '#3e8bff'][i % 4]}"/>`).join('')}
        <rect y="${floor}" width="${w}" height="${h - floor}" fill="#ffc785"/><ellipse cx="${w * 0.5}" cy="${floor + (h - floor) * 0.45}" rx="${w * 0.42}" ry="${(h - floor) * 0.3}" fill="#9fd7ff"/>`;
  }
}

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Big word or number at the top, white with a dark outline so it reads on
// a phone.
function caption(text, w, h) {
  if (!text) return '';
  // DejaVu Sans Bold glyphs average ~0.66 em wide.
  const size = Math.min(Math.min(w, h * 0.6) * 0.17, (w * 0.86) / (Math.max(3, text.length) * 0.66));
  const y = h * (h > w ? 0.17 : 0.16);
  return `<text x="${w / 2}" y="${y}" text-anchor="middle" font-family="DejaVu Sans" font-weight="bold" font-size="${size}" fill="#ffffff" stroke="${INK}" stroke-width="${size * 0.12}" paint-order="stroke" stroke-linejoin="round">${esc(text)}</text>`;
}

function layout(spec, w, h) {
  const vertical = h > w;
  const floor = h * (vertical ? 0.8 : 0.84);
  // Big enough to read on a phone; smaller when a row of props is counted
  // above them so heads stay clear of the props.
  const crowd = spec.cast.length === 3 ? 0.72 : spec.cast.length === 2 ? 0.92 : 1.15;
  const counted = spec.count > 0 ? (vertical ? 0.78 : 0.8) : 1;
  const scale = (vertical ? 1.75 : 1.05) * crowd * counted * (Math.min(w, h) / 1080);
  const slots = spec.cast.length === 1 ? [0.5] : spec.cast.length === 2 ? [0.3, 0.7] : [0.18, 0.5, 0.82];
  return { floor, scale, slots };
}

function propsLayer(spec, w, h, floor, scale, slots) {
  if (spec.prop === 'none') return '';
  const vertical = h > w;
  if (spec.bedtime) {
    const z = Math.min(w, h) * 0.21;
    const cx = spec.cast.length > 1 ? w * 0.5 : w * 0.78;
    return prop(spec.prop, cx, floor - 145 * scale, z, spec.color);
  }
  if (spec.count > 0) {
    const n = spec.count;
    const perRow = n <= 3 ? n : n <= 6 ? 3 : n <= 8 ? 4 : 5;
    const rows = Math.ceil(n / perRow);
    const cell = Math.min(w * 0.82 / perRow, (vertical ? h * 0.2 : h * 0.3) / rows);
    const top = vertical ? h * 0.21 : h * 0.22;
    const out = [];
    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / perRow);
      const inRow = Math.min(perRow, n - row * perRow);
      const col = i % perRow;
      const cx = w / 2 + (col - (inRow - 1) / 2) * cell;
      const cy = top + (row + 0.5) * cell;
      out.push(prop(spec.prop, cx, cy, cell * 0.85, spec.color));
    }
    return out.join('');
  }
  // One big prop held up beside the first character.
  const z = 260 * scale;
  const x = Math.min(w - z * 0.6, w * slots[0] + 150 * scale);
  return prop(spec.prop, x, floor - 330 * scale, z, spec.color);
}

export function cartoonSvg(spec, { width, height }, layer = 'all') {
  const { floor, scale, slots } = layout(spec, width, height);
  const bits = [];
  if (layer !== 'cast') {
    bits.push(place(spec.place, width, height, floor));
    if (spec.bedtime) bits.push(`<rect width="${width}" height="${height}" fill="#18204b" opacity="${spec.place === 'night' ? 0.1 : 0.46}"/>`);
    bits.push(propsLayer(spec, width, height, floor, scale, slots));
    const text = spec.caption || (spec.count ? String(spec.count) : '');
    bits.push(caption(text, width, height));
  }
  if (layer !== 'scene') {
    spec.cast.forEach((member, i) => {
      bits.push(`<ellipse cx="${width * slots[i]}" cy="${floor + 8 * scale}" rx="${110 * scale}" ry="${22 * scale}" fill="#000" opacity="0.15"/>`);
      bits.push(DRAW[member.who](width * slots[i], floor, scale, member.mood));
    });
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bits.join('')}</svg>`;
}

// A shot of `seconds`: the scene stays put and the cast bobs (faster when
// excited, a slow sway when sleepy or sad). Returns the still for thumbnails
// and the clip the render plays.
export async function renderCartoonShot(spec, size, seconds, base, seed = 0) {
  const still = `${base}.jpg`;
  const scene = `${base}-scene.png`;
  const cast = `${base}-cast.png`;
  await sharp(Buffer.from(cartoonSvg(spec, size))).jpeg({ quality: 92 }).toFile(still);
  await sharp(Buffer.from(cartoonSvg(spec, size, 'scene'))).png().toFile(scene);
  await sharp(Buffer.from(cartoonSvg(spec, size, 'cast'))).png().toFile(cast);
  const mood = spec.cast[0]?.mood || 'happy';
  const speed = spec.bedtime ? 0.45 : mood === 'excited' ? 2.6 : mood === 'sleepy' || mood === 'sad' ? 0.9 : 1.7;
  const hop = Math.round((spec.bedtime ? 6 : mood === 'sleepy' || mood === 'sad' ? 10 : 26) * Math.min(size.width, size.height) / 1080);
  const phase = (seed % 7) * 0.4;
  const clip = `${base}.mp4`;
  const duration = Math.max(0.5, seconds);
  await ffmpeg([
    '-loop', '1', '-framerate', '30', '-i', scene,
    '-loop', '1', '-framerate', '30', '-i', cast,
    '-filter_complex', `[0:v][1:v]overlay=x='${(hop * 0.4).toFixed(0)}*sin(t*${(speed * 1.6).toFixed(2)}+${phase})':y='-abs(sin(t*${speed.toFixed(2)}*PI/2+${phase}))*${hop}':eval=frame,format=yuv420p[v]`,
    '-map', '[v]', '-t', duration.toFixed(3), '-r', '30',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-an', clip
  ]);
  return { image: still, clip: { path: clip, duration } };
}

// Same return shape as generateFreeVisuals. Every picture is drawn from the
// scene's own spec, so it always matches the words: no relevance check.
export async function generateCartoonVisuals(channel, script, workDir, plan) {
  const vertical = channel.format === 'short';
  const size = vertical ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
  const sources = [];
  const sceneLog = [];
  let previous = null;
  const sceneEntries = [];
  const tasks = [];
  for (const item of plan.scenes) {
    const scene = script.scenes[item.index];
    const spec = normalizeCartoon(scene.cartoon, previous);
    if (channel.contentStyle === 'bedtime') spec.bedtime = true;
    previous = spec;
    scene.cartoon = spec;
    const seconds = scene.speechDuration
      ? scene.speechDuration + (item.pauseSeconds ?? 0.3)
      : (scene.duration || 4);
    const planned = spec.bedtime ? [{ duration: seconds }] : planShots(scene.narration || '', seconds);
    const entry = { item, scene, spec, shots: [] };
    sceneEntries.push(entry);
    for (const [shot, { duration }] of planned.entries()) {
      // A later shot of the same scene swaps who stands where, so a long
      // line does not hold one identical frame.
      const framed = shot % 2 ? { ...spec, cast: [...spec.cast].reverse() } : spec;
      const base = path.join(workDir, `cartoon-${String(item.index).padStart(3, '0')}-${shot}`);
      tasks.push({ entry, item, spec, shot, framed, duration, base });
    }
  }
  const concurrency = Math.min(4, Math.max(2, availableParallelism?.() || 2));
  await mapLimit(tasks, concurrency, async (task) => {
    task.visual = await renderCartoonShot(task.framed, size, task.duration, task.base, task.item.index + task.shot);
  });
  for (const task of tasks) {
    const { entry, item, spec, shot, duration, visual } = task;
    sources.push({ provider: 'cartoon', id: `${item.index}-${shot}`, kind: 'video', license: 'original', query: spec.place });
    sceneLog.push({ scene: item.index, shot, provider: 'cartoon', query: `${spec.place} ${spec.cast.map((m) => `${m.who}:${m.mood}`).join(' ')} ${spec.prop}${spec.count ? ` x${spec.count}` : ''}`, score: 1, reason: 'drawn from the scene spec', real: true });
    entry.shots.push({
      ...visual,
      camera: 'push-in',
      pace: 0.85,
      real: true,
      relevant: true,
      score: 1,
      reason: 'drawn from the scene spec',
      duration,
      transition: shot === 0 ? (item.transition || 'cut') : 'fade',
      transitionSeconds: shot === 0 ? (item.transitionSeconds || 0) : 0.2
    });
  }
  for (const { scene, shots } of sceneEntries) {
    scene.shots = shots;
    scene.relevant = true;
    scene.imagery = 'real';
    scene.image = shots[0].image;
  }
  return { providers: { cartoon: sources.length }, count: plan.scenes.length, clips: sources.length, sources, sceneLog };
}
