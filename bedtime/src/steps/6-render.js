// Step 6 - render. The edit plan (the model, or the deterministic default) picks
// scene order, which scenes survive, the camera move, the transition,
// and the breath between lines. Each kept scene becomes
// a segment of exactly its narration plus that breath. Segments are hard-cut
// or faded at their own edges (so the concat stays the same length as the
// audio) and muxed with the voice track.
import path from 'path';
import { availableParallelism } from 'os';
import { writeFile } from 'fs/promises';
import { ffmpeg } from '../lib/ffmpeg.js';
import { cameraExprs } from '../lib/editPlan.js';
import { fitClip } from '../lib/videoClips.js';
import { bedKind, cutTimes, mixVoiceWithBed, pickBed } from '../lib/audioBed.js';
import { mapLimit } from '../lib/retry.js';
import { frameSize } from './5-visuals.js';

const FPS = 30;
const PRESCALE = 1.5; // render zoompan on a larger canvas to avoid sub-pixel jitter

export function coverScale(w, h) {
  return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;
}

export function edgeFade(transition, seconds, duration) {
  if (transition !== 'fade' && transition !== 'dip') return '';
  const fadeSeconds = Number(seconds);
  if (!Number.isFinite(fadeSeconds)) return '';
  const d = Math.min(fadeSeconds, duration / 4);
  if (!(d >= 0.05)) return '';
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

// Render one segment per kept shot (or one per scene when the plan has no
// shots) with bounded concurrency and concat them into a silent track.
async function renderSegments(scenes, size, workDir) {
  const tasks = [];
  for (const scene of scenes) {
    const pieces = scene.shots?.length
      ? scene.shots
      : [{ ...scene, duration: scene.duration }];
    for (const piece of pieces) {
      const seg = tasks.length;
      tasks.push({
        sceneIndex: scene.index,
        seconds: piece.duration || scene.duration,
        clip: piece.clip || (scene.shots?.length ? null : scene.clip),
        image: piece.image || scene.image,
        camera: piece.camera || scene.camera,
        pace: piece.pace || scene.pace || 1,
        transition: piece.transition || scene.transition,
        transitionSeconds: piece.transitionSeconds ?? scene.transitionSeconds,
        out: path.join(workDir, `seg-${String(seg).padStart(3, '0')}.mp4`)
      });
    }
  }

  const concurrency = Math.min(4, Math.max(2, availableParallelism?.() || 2));
  await mapLimit(tasks, concurrency, async (task) => {
    if (task.clip?.path) {
      try {
        await clipSegment(task.clip, task.seconds, task.transition, task.transitionSeconds, size, task.out);
        return;
      } catch (error) {
        console.warn(`[render] scene ${task.sceneIndex} clip unusable (${error.message}) - camera move on the still`);
      }
    }
    await stillSegment(
      task.image, task.seconds, task.camera, task.pace,
      task.transition, task.transitionSeconds, size, task.out
    );
  });

  const list = path.join(workDir, 'segments.txt');
  await writeFile(list, tasks.map((t) => `file '${t.out}'`).join('\n'));
  const silent = path.join(workDir, 'visuals.mp4');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', silent]);
  return silent;
}

// Voice track (padded speech or the sung track) plus the optional music bed
// (a bundled instrumental nursery tune when present, otherwise a procedural pad).
async function buildAudioTrack(channel, script, scenes, voice, workDir) {
  let audioPath = script.sung ? voice.audioPath : await assembleSpeech(scenes, workDir);
  const music = script.sung ? null : (voice.nursery && !voice.nursery.vocals ? voice.nursery : null);
  const bed = script.sung ? null : pickBed(channel, script.narration || script.scenes?.[0]?.narration || channel.id);
  if (music || bed) {
    const mixed = path.join(workDir, 'bed-mix.m4a');
    const info = await mixVoiceWithBed({
      voicePath: audioPath,
      outPath: mixed,
      duration: scenes.reduce((sum, scene) => sum + scene.duration, 0),
      cuts: cutTimes(scenes),
      bed,
      music,
      sfx: bedKind(channel) === 'tech'
    });
    audioPath = mixed;
    console.log(`[audio] bed ${info.bedId} (${info.license})${info.sfx ? ' with whoosh and click' : ''}`);
  }
  return audioPath;
}

async function muxVideoWithAudio(silent, audioPath, workDir) {
  const out = path.join(workDir, 'final.mp4');
  const args = ['-i', silent, '-i', audioPath, '-map', '0:v', '-map', '1:a', '-c:v', 'copy'];
  args.push('-c:a', 'aac', '-b:a', '160k', '-shortest', '-movflags', '+faststart', out);
  await ffmpeg(args);
  return out;
}

export async function renderVideo(channel, script, voice, workDir, plan) {
  const size = frameSize(channel.format);
  const scenes = orderedScenes(script, plan);
  const silent = await renderSegments(scenes, size, workDir);
  const audioPath = await buildAudioTrack(channel, script, scenes, voice, workDir);
  return muxVideoWithAudio(silent, audioPath, workDir);
}
