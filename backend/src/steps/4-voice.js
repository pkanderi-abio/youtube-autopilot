// Step 4 - AI voiceover, synthesized PER SCENE so each scene's on-screen
// duration is exactly the length of its own narration plus the pause the
// edit plan chose. Sung-recording videos instead loop the bundled track
// and split its length evenly across the scenes. The final mux happens in
// the render step, after the edit plan has picked order and pauses.
import path from 'path';
import { synthesize } from '../lib/tts.js';
import { ffmpeg, probeDuration } from '../lib/ffmpeg.js';
import { prepareNurseryAudio, NURSERY_TARGET_DURATION } from '../lib/nurseryAudio.js';
import { mapLimit } from '../lib/retry.js';

const VOICE_CONCURRENCY = 3;

export async function generateVoice(channel, script, workDir, { nursery, keep } = {}) {
  if (nursery && script.sung) {
    const total = NURSERY_TARGET_DURATION[channel.format] || NURSERY_TARGET_DURATION.short;
    const mp3 = path.join(workDir, 'voice.mp3');
    const out = path.join(workDir, 'voice.m4a');
    await prepareNurseryAudio(nursery, mp3, total);
    await ffmpeg(['-i', mp3, '-c:a', 'aac', '-b:a', '160k', out]);
    const each = total / script.scenes.length;
    script.scenes.forEach((s) => { s.duration = each; });
    return { audioPath: out, duration: total, provider: `bundled:${nursery.filename}`, sung: true };
  }

  const keepSet = keep ? new Set(keep) : null;
  const targets = script.scenes
    .map((scene, i) => ({ scene, i }))
    .filter(({ i }) => !keepSet || keepSet.has(i));
  const results = await mapLimit(targets, VOICE_CONCURRENCY, async ({ scene, i }) => {
    const file = path.join(workDir, `vo-${String(i).padStart(3, '0')}.mp3`);
    const provider = await synthesize(scene.narration, file, { voice: channel.voice, rate: channel.voiceRate });
    const wav = path.join(workDir, `vo-${String(i).padStart(3, '0')}.wav`);
    await ffmpeg(['-i', file, '-ar', '24000', '-ac', '1', wav]);
    scene.audioPath = wav;
    scene.speechDuration = await probeDuration(wav);
    return { provider, duration: scene.speechDuration };
  });
  const providers = new Set(results.map((r) => r.provider));
  const speech = results.reduce((sum, r) => sum + r.duration, 0);
  return {
    duration: speech,
    provider: [...providers].join('+') || 'edge',
    sung: false,
    nursery: nursery && !nursery.vocals ? nursery : null
  };
}
