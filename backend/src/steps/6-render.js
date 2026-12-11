// Step 6 - render. The edit plan (Grok, or the deterministic default) picks
// scene order, which scenes survive, the camera move, the transition, the
// caption chunk size, and the breath between lines. Each kept scene becomes
// a segment of exactly its narration plus that breath. Segments are hard-cut
// or faded at their own edges (so the concat stays the same length as the
// audio) and muxed with the voice track.
import path from 'path';
import { writeFile } from 'fs/promises';
import { ffmpeg } from '../lib/ffmpeg.js';
import { cameraExprs } from '../lib/editPlan.js';
import { fitClip } from '../lib/videoClips.js';
import { frameSize } from './5-visuals.js';

const FPS = 30;
const PRESCALE = 1.5; // render zoompan on a larger canvas to avoid sub-pixel jitter

function coverScale(w, h) {
  return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;
}

function edgeFade(transition, seconds, duration) {
  const d = Math.min(seconds, duration / 4);
  if (!(transition === 'fade' || transition === 'dip') || d < 0.05) return '';
  const outStart = Math.max(0, duration - d).toFixed(3);
  const colour = transition === 'dip' ? ':color=black' : '';
  return `,fade=t=in:st=0:d=${d.toFixed(3)}${colour},fade=t=out:st=${outStart}:d=${d.toFixed(3)}${colour}`;
}

async function clipSegment(clip, seconds, transition, transitionSeconds, { width, height }, out) {
  const { stretch, copies } = fitClip(clip.duration, seconds);
  const fade = edgeFade(transition, transitionSeconds, seconds);
  const vf = `setpts=${stretch.toFixed(4)}*PTS,${coverScale(width, height)},fps=${FPS},format=yuv420p${fade}`;
  const input = copies > 1
    ? ['-stream_loop', String(copies - 1), '-i', clip.path]
    : ['-i', clip.path];
  await ffmpeg([
    ...input,
    '-vf', vf,
    '-t', seconds.toFixed(3),
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', out
  ]);
}

async function stillSegment(image, seconds, camera, pace, transition, transitionSeconds, { width, height }, out) {
  const frames = Math.max(1, Math.round(seconds * FPS));
  const [z, x, y] = cameraExprs(camera, frames, pace);
  const bw = Math.round(width * PRESCALE / 2) * 2;
  const bh = Math.round(height * PRESCALE / 2) * 2;
  const fade = edgeFade(transition, transitionSeconds, frames / FPS);
  await ffmpeg([
    '-i', image,
    '-vf', `${coverScale(bw, bh)},zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${width}x${height}:fps=${FPS},format=yuv420p${fade}`,
    '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-an', out
  ]);
}

// ---- captions (ASS, burned with libass from ffmpeg-static) ----------------
function assTime(t) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(2).padStart(5, '0');
  return `${h}:${String(m).padStart(2, '0')}:${s}`;
}

export function buildAss(scenes, { width, height }, vertical) {
  const size = vertical ? 88 : 64;
  const marginV = vertical ? Math.round(height * 0.28) : 70;
  const lines = [];
  let t = 0;
  for (const scene of scenes) {
    const text = scene.caption ?? scene.narration;
    const speak = Math.max(0.5, scene.duration - (scene.caption != null ? 0 : (scene.pauseSeconds ?? 0.3)));
    if (text) {
      const words = text.split(/\s+/).filter(Boolean);
      const chunk = scene.captionWords || (vertical ? 3 : 6);
      const chunks = [];
      for (let i = 0; i < words.length; i += chunk) chunks.push(words.slice(i, i + chunk).join(' '));
      const totalChars = chunks.reduce((n, c) => n + c.length, 0) || 1;
      let ct = t;
      for (const c of chunks) {
        const d = speak * (c.length / totalChars);
        lines.push(`Dialogue: 0,${assTime(ct)},${assTime(ct + d)},Cap,,0,0,0,,${c.replace(/[{}\\]/g, '')}`);
        ct += d;
      }
    }
    t += scene.duration;
  }
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,DejaVu Sans,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,1,0,0,0,100,100,0,0,1,6,2,2,60,60,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${lines.join('\n')}
`;
}

function orderedScenes(script, plan) {
  return plan.scenes.map((item) => {
    const scene = script.scenes[item.index];
    const duration = script.sung ? scene.duration : scene.speechDuration + item.pauseSeconds;
    return { ...scene, ...item, duration };
  });
}

async function assembleSpeech(scenes, workDir) {
  const parts = [];
  for (const [i, scene] of scenes.entries()) {
    if (!scene.audioPath) throw new Error(`[render] scene ${scene.index} has no voice track`);
    const padded = path.join(workDir, `vo-edit-${String(i).padStart(3, '0')}.wav`);
    await ffmpeg(['-i', scene.audioPath, '-af', `apad=pad_dur=${scene.pauseSeconds.toFixed(3)}`, '-ar', '24000', '-ac', '1', padded]);
    parts.push(padded);
  }
  const list = path.join(workDir, 'vo-list.txt');
  await writeFile(list, parts.map((p) => `file '${p}'`).join('\n'));
  const out = path.join(workDir, 'voice.m4a');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list,
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-c:a', 'aac', '-b:a', '160k', out]);
  return out;
}

export async function renderVideo(channel, script, voice, workDir, plan) {
  const size = frameSize(channel.format);
  const scenes = orderedScenes(script, plan);
  const segments = [];

  for (const [i, scene] of scenes.entries()) {
    const base = path.join(workDir, `seg-${String(i).padStart(3, '0')}.mp4`);
    if (scene.clip?.path) {
      try {
        await clipSegment(scene.clip, scene.duration, scene.transition, scene.transitionSeconds, size, base);
        segments.push(base);
        continue;
      } catch (error) {
        console.warn(`[render] scene ${scene.index} clip unusable (${error.message}) - camera move on the still`);
      }
    }
    await stillSegment(
      scene.image, scene.duration, scene.camera, scene.pace,
      scene.transition, scene.transitionSeconds, size, base
    );
    segments.push(base);
  }

  const list = path.join(workDir, 'segments.txt');
  await writeFile(list, segments.map((s) => `file '${s}'`).join('\n'));
  const silent = path.join(workDir, 'visuals.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', silent]);

  const audioPath = script.sung ? voice.audioPath : await assembleSpeech(scenes, workDir);
  const out = path.join(workDir, 'final.mp4');
  const args = ['-i', silent, '-i', audioPath, '-map', '0:v', '-map', '1:a'];
  if (channel.captions) {
    const assPath = path.join(workDir, 'captions.ass');
    await writeFile(assPath, buildAss(scenes, size, channel.format === 'short'));
    args.push('-vf', `ass=${assPath}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20');
  } else {
    args.push('-c:v', 'copy');
  }
  args.push('-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', out);
  await ffmpeg(args);
  return out;
}
