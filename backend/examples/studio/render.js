// Original illustrated Shorts. Run from examples/studio with a channel id.
import sharp from 'sharp';
import fs from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
const id = process.argv[2],
  kids = id === 'channel2',
  space = id === 'channel1';
const fps = 24,
  lines = fs
    .readFileSync(id + '.txt', 'utf8')
    .trim()
    .split('\n');
const channelName = JSON.parse(
  fs.readFileSync(new URL('../../config/channels.json', import.meta.url), 'utf8'),
).channels.find(channel => channel.id === id).name;
const brand = channelName.toUpperCase()
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const ink = '#10243a',
  white = '#fff9ea',
  gold = '#ffcc59',
  mint = '#62e7cd',
  red = '#f95b47';
const txt = (x, y, s, size = 40, c = white) =>
  `<text x="${x}" y="${y}" font-family="DejaVu Sans" font-size="${size}" font-weight="bold" text-anchor="middle" fill="${c}">${s}</text>`;
const rect = (x, y, w, h, c, r = 0) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}" rx="${r}"/>`;
const dot = (x, y, r, c) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>`;
const line = (x, y, X, Y, c, w = 4) =>
  `<path d="M${x} ${y}L${X} ${Y}" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
const group = (x, y, a, body) =>
  `<g transform="translate(${x} ${y}) rotate(${a})">${body}</g>`;
const rep = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
const ring = (x, y, r, c, w, d = 'none') =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${c}" stroke-width="${w}" stroke-dasharray="${d}"/>`;
const planet = (r) =>
  dot(0, 0, r + 7, '#297998') +
  dot(0, 0, r, '#125782') +
  `<g transform="scale(${r / 180})"><path fill="#39b59b" d="M-147 -96 Q-103 -154 -38 -154 L-58 -100 -20 -67 -76 -19 -54 18 -126 -15Z M-62 23 L-22 10 19 57 -53 135 -48 77Z M30 -90 L97 -120 148 -58 106 -52 58 -62 94 -25 60 58 28 45 7 -17 46 -47Z M97 86 L144 62 120 120Z"/></g>`;
const stars = rep(95, (i) =>
  dot((i * 317) % 720, (i * i * 97) % 1260, 1 + (i % 3) * 0.5, '#587591'),
);
function orbit(i, p, t) {
  const a = t * 20 - 65,
    r = 253;
  const station =
    rect(-76, -23, 56, 46, '#779aff', 3) +
    rect(20, -23, 56, 46, '#779aff', 3) +
    line(-55, 0, 55, 0, white, 5) +
    rect(-18, -30, 36, 60, white, 9) +
    rect(-13, -17, 26, 14, ink);
  if (i === 7 || i === 8) {
    const y = 575 + 20 * Math.sin(t * 2);
    return (
      ring(350, 570, 236, '#315479', 20) +
      group(
        282,
        y,
        -15,
        rect(-52, -10, 104, 146, white, 30) +
          rect(-35, 27, 70, 52, '#6284ae', 8) +
          dot(0, -48, 76, white) +
          rect(-61, -92, 122, 83, ink, 40) +
          line(-30, -70, -8, -76, gold, 8) +
          line(-35, 100, -60, 177, white, 37) +
          line(35, 103, 46, 179, white, 37) +
          line(42, 8, 111, 38, white, 34) +
          line(-40, 8, -95, -4, white, 34),
      ) +
      group(
        460,
        y + 23,
        t * 9,
        line(0, -30, 0, 50, gold, 16) +
          line(0, -30, 20, -50, gold, 13) +
          line(0, -30, -20, -50, gold, 13) +
          ring(0, 53, 13, gold, 8),
      )
    );
  }
  let s = group(350, 602, t * 2, planet(175));
  if (i >= 1 && i <= 4) {
    const angle = i < 3 ? 0.66 : 1.37,
      f = (p) => [
        350 + (245 - 70 * p * p) * Math.sin(angle * p),
        602 - (245 - 70 * p * p) * Math.cos(angle * p),
      ];
    const [x, y] = f(p);
    return (
      s +
      `<path d="M317 437L350 356 388 444Z" fill="#93b4c8"/>` +
      rep(30, (j) => dot(...f(j / 30), 3, white)) +
      dot(x, y, 16, gold) +
      line(x, y + 22, x - (x - 350) * 0.24, y + 22 + (602 - y) * 0.24, red, 7)
    );
  }
  return (
    s +
    ring(350, 602, r, '#82a7c0', 3, '8 10') +
    group(
      350,
      602,
      a,
      line(0, -207, 0, -145, gold, 6) +
        line(0, -145, -13, -161, gold) +
        line(0, -145, 13, -161, gold) +
        group(0, -r, 0, i === 5 ? dot(0, 0, 18, gold) : station),
    )
  );
}
function ancient(i, p, t) {
  if (i === 2 || i === 3 || i === 4) {
    const x = i === 2 ? 0 : 30;
    return (
      dot(340 - x, 351, 52, gold) +
      rep(6, (j) =>
        line(120 + j * 80, 423, 120 + j * 80 + x, 713, '#ad8350', 3),
      ) +
      rect(92, 710, 509, 12, gold) +
      line(340, 712, 340, 458, white, 15) +
      line(340, 698, 340 + x, 698, red, 13) +
      line(340, 458, 340 + x, 698, mint, 5) +
      txt(350, 811, i === 2 ? 'SYENE' : 'ALEXANDRIA', 34, gold) +
      (i === 4 ? txt(448, 543, '7.2°', 42, mint) : '')
    );
  }
  if (i === 8 || i === 9)
    return (
      rep(
        3,
        (j) =>
          `<path fill="${['#da9042', '#eeb555', '#ffdf97'][j]}" d="M${65 + j * 155} 663 l137 -210 137 210Z"/>`,
      ) +
      txt(351, 407, i === 8 ? '5,000' : '5,000 × 50', 64, gold) +
      txt(350, 774, i === 8 ? 'STADIA' : '250,000 STADIA', 46, mint)
    );
  let s = group(350, 624, 0, planet(190));
  if (i >= 7)
    return (
      s +
      rep(50, (j) =>
        group(
          350,
          624,
          j * 7.2,
          line(0, -208, 0, -235, j <= p * 50 ? gold : '#38638a', 10),
        ),
      ) +
      txt(350, 642, '1 / 50', 61)
    );
  return (
    s +
    rep(7, (j) => line(133 + j * 70, 307, 133 + j * 70, 478, '#bda263', 3)) +
    group(
      350,
      624,
      0,
      line(0, 0, 0, -189, white) +
        line(0, -190, 0, -280, gold, 10) +
        group(
          0,
          0,
          -32,
          line(0, 0, 0, -189, white) + line(0, -190, 0, -280, mint, 10),
        ),
    ) +
    txt(350, 883, 'ANGLE EXAGGERATED', 20, gold)
  );
}
function train(i, p, t) {
  const shape = (n, x, y, a) =>
    group(
      x,
      y,
      a,
      [
        rect(-60, -60, 120, 120, red, 12),
        '<path d="M0 -76L72 56H-72Z" fill="#8761d5"/>',
        dot(0, 0, 62, '#0786ad'),
      ][n],
    );
  let s =
    dot(569, 307, 44, '#ffc641') +
    rep(3, (j) =>
      dot(110 + j * 54 + 35 * Math.sin(t * 0.6), 303 - (j % 2) * 22, 45, white),
    ) +
    dot(90, 1060, 433, '#93d897') +
    dot(622, 1084, 481, '#70cba4') +
    rect(0, 795, 720, 260, '#ffe7b0') +
    rect(0, 799, 720, 11, ink);
  if (i < 8)
    s += rep(3, (j) =>
      shape(
        j,
        155 + 190 * j,
        421 - (i === 7 && j === 2 ? 32 * p : 0),
        j === 2 ? t * 30 : 0,
      ),
    );
  const x = i === 11 ? 340 + 650 * p : 340 + 12 * Math.sin(t * 2);
  const wheel = (dx) =>
    group(
      dx,
      0,
      t * 155,
      dot(0, 0, 57, ink) +
        dot(0, 0, 45, '#0786ad') +
        line(-30, 0, 30, 0, white, 7) +
        line(0, -30, 0, 30, white, 7) +
        dot(0, 0, 14, gold),
    );
  const n = i < 4 ? 0 : i < 6 ? 1 : 2;
  s += group(
    x,
    740,
    0,
    rect(-185, -144, 360, 126, '#e63849', 28) +
      rect(-164, -214, 142, 140, '#e63849', 18) +
      rect(-185, -230, 184, 28, ink, 13) +
      rect(-139, -193, 93, 77, white, 12) +
      rect(83, -190, 53, 63, ink, 8) +
      rect(68, -193, 83, 19, ink, 6) +
      dot(66, -103, 11, ink) +
      dot(128, -103, 11, ink) +
      '<path d="M72 -77Q97 -51 122 -77" stroke="#10243a" stroke-width="7" fill="none"/>' +
      wheel(-104) +
      (i >= 8
        ? wheel(100)
        : i >= 2 && i < 6
          ? shape(n, 100, -24 * Math.abs(Math.sin(p * 9.42)), p * 170)
          : ring(100, 0, 53, ink, 6, '10 8')),
  );
  if (i === 10) s += ring(336, 404, 94, '#0786ad', 17, `${590 * p} 700`);
  return s;
}
function caption(s) {
  const rows = [''];
  for (const word of s.split(' ')) {
    if ((rows.at(-1) + ' ' + word).length > 26) rows.push('');
    rows[rows.length - 1] = (rows.at(-1) + ' ' + word).trim();
  }
  return rows
    .map((l, j) => txt(340, 947 + j * 39, l, 33, kids ? ink : white))
    .join('');
}
const titles = kids
  ? [
      'A missing wheel',
      'Which one rolls?',
      'Square',
      'Four corners',
      'Triangle',
      'Three corners',
      'Find the circle',
      'Circle',
      'It fits!',
      'Round and round',
      'Your turn',
      'Bye bye!',
    ]
  : space
    ? [
        'Falling forever?',
        'Throw it sideways',
        'Gravity pulls',
        'Add more speed',
        'Remove the air',
        'Follow the curve',
        'Orbit',
        'Free fall',
        'Same motion',
        'Gravity at work',
      ]
    : [
        'Measure Earth',
        'Eratosthenes',
        'High noon',
        'A shadow',
        'One small angle',
        'Parallel sunlight',
        'Curved ground',
        '7.2° ÷ 360°',
        'Two cities',
        'One planet',
        'From part to whole',
      ];
if (titles.length !== lines.length) throw Error('Scene count does not match the storyboard');
const rendered = [];
const out = spawn(
  process.env.FFMPEG_PATH || 'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    '-s',
    '720x1280',
    '-r',
    String(fps),
    '-i',
    '-',
    '-c:v',
    'libx264',
    '-threads',
    '3',
    '-preset',
    'veryfast',
    '-crf',
    '17',
    '-pix_fmt',
    'yuv420p',
    id + '-silent.mp4',
  ],
  { stdio: ['pipe', 'inherit', 'inherit'] },
);
const done = once(out, 'exit');
let frames = 0,
  srt = '',
  audio = [];
const stamp = (n) =>
  new Date((n * 1000) / fps).toISOString().slice(11, 23).replace('.', ',');
for (const [i, l] of lines.entries()) {
  const raw = execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
    '-v',
    'error',
    '-i',
    id + '-' + i + '.wav',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-f',
    's16le',
    '-',
  ]);
  const count =
    Math.ceil(raw.length / 4000) +
    (kids && [1, 4, 6, 10].includes(i) ? 43 : kids ? 14 : 6);
  audio.push(raw, Buffer.alloc(count * 4000 - raw.length));
  srt += `${i + 1}\n${stamp(frames)} --> ${stamp(frames + count)}\n${l}\n\n`;
  for (let j = 0; j < count; j++, frames++) {
    const p = j / count,
      t = frames / fps,
      c = kids ? ink : gold;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="1280">${rect(0, 0, 720, 1280, kids ? '#c4f2ff' : space ? '#081630' : '#122535')}${kids ? '' : stars}${kids ? train(i, p, t) : space ? orbit(i, p, t) : ancient(i, p, t)}${txt(347, 133, brand, 24, c)}${txt(348, 228, titles[i], titles[i].length > 15 ? 49 : 59, kids ? ink : white)}${kids ? rect(0, 880, 720, 400, '#ffe7b0') : ''}${caption(l)}${rect(65, 1140, (550 * (i + p)) / lines.length, 6, kids ? '#0786ad' : gold, 3)}</svg>`;
    const frame = sharp(Buffer.from(svg)).removeAlpha();
    if (i === 2 && j === 1)
      await frame
        .clone()
        .jpeg()
        .toFile(id + '-B.jpg');
    if (i === 0 && j === 1)
      await frame
        .clone()
        .jpeg()
        .toFile(id + '.jpg');
    const pixels = await frame.raw().toBuffer();
    if (j === 0) {
      // Inspect the illustration area excluding captions, branding and progress.
      const colors = new Set();
      for (let y = 300; y < 875; y += 5) {
        for (let x = 80; x < 620; x += 5) colors.add(pixels.readUIntBE((720 * y + x) * 3, 3));
      }
      if (colors.size < 5) throw Error('Missing artwork for scene '+i);
      rendered.push({ index: i, frames: count, colors: colors.size });
    }
    if (!out.stdin.write(pixels))
      await once(out.stdin, 'drain');
  }
}
fs.writeFileSync(id + '-render.json', JSON.stringify({seconds: frames / fps, rendered}));
out.stdin.end();
if ((await done)[0]) throw Error('render failed');
fs.writeFileSync(id + '.srt', srt);
execFileSync(
  process.env.FFMPEG_PATH || 'ffmpeg',
  [
    '-v',
    'error',
    '-y',
    '-i',
    id + '-silent.mp4',
    '-f',
    's16le',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-i',
    '-',
    '-af',
    'loudnorm=I=-16:TP=-1.5:LRA=9',
    '-ar',
    '48000',
    '-c:a',
    'aac',
    '-c:v',
    'copy',
    '-movflags',
    '+faststart',
    id + '.mp4',
  ],
  { input: Buffer.concat(audio) },
);
fs.unlinkSync(id + '-silent.mp4');
