import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { ffmpeg, probeDuration } from '../src/lib/ffmpeg.js';
import { bedKind, cutTimes, mixVoiceWithBed, pickBed } from '../src/lib/audioBed.js';
import { resolveNurseryAudio } from '../src/lib/nurseryAudio.js';

describe('explainer audio bed', () => {
  it('gives TeslaTravel, Storytime, and History Unearthed distinct natural male voices', () => {
    const { channels } = JSON.parse(readFileSync(new URL('../config/channels.json', import.meta.url), 'utf8'));
    const facts = channels.find((channel) => channel.id === 'channel1');
    const kids = channels.find((channel) => channel.id === 'channel2');
    const history = channels.find((channel) => channel.id === 'channel3');
    assert.equal(facts.voice, 'en-GB-OliverNeural');
    assert.equal(facts.voiceRate, '+4%');
    assert.equal(facts.audioBed, 'tech');
    assert.equal(kids.voice, 'en-US-BrianMultilingualNeural');
    assert.equal(kids.audioBed, 'gentle');
    assert.equal(history.voice, 'en-US-ChristopherNeural');
    assert.equal(history.audioBed, 'tech');
  });

  it('rotates tech beds and keeps kids on a gentle bed with no requirement for sfx', () => {
    const ids = new Set();
    for (const seed of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta']) {
      ids.add(pickBed({ audioBed: 'tech' }, seed).id);
    }
    assert.ok(ids.size >= 2);
    assert.equal(pickBed({ madeForKids: true }, 'lullaby').kind, 'gentle');
    assert.equal(bedKind({ audioBed: 'none' }), 'none');
    assert.equal(pickBed({ audioBed: 'none' }, 'x'), null);
  });

  it('mixes a ducked tech bed under a short voice clip', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bed-'));
    try {
      const voice = path.join(dir, 'voice.m4a');
      await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=1.2', '-c:a', 'aac', voice]);
      const out = path.join(dir, 'mix.m4a');
      const info = await mixVoiceWithBed({
        voicePath: voice,
        outPath: out,
        duration: 1.2,
        cuts: [0.6],
        bed: pickBed({ audioBed: 'tech' }, 'window'),
        sfx: true
      });
      assert.equal(info.license, 'CC0-1.0');
      assert.equal(info.sfx, true);
      const duration = await probeDuration(out);
      assert.ok(duration > 0.8 && duration < 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('mixes a ducked instrumental nursery track under a short voice clip', async () => {
    const nursery = await resolveNurseryAudio('london-bridge-is-falling-down.ogg');
    assert.ok(nursery && !nursery.vocals);
    const dir = await mkdtemp(path.join(tmpdir(), 'nursery-bed-'));
    try {
      const voice = path.join(dir, 'voice.m4a');
      await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=1.2', '-c:a', 'aac', voice]);
      const out = path.join(dir, 'mix.m4a');
      const info = await mixVoiceWithBed({
        voicePath: voice,
        outPath: out,
        duration: 1.2,
        cuts: [0.6],
        bed: pickBed({ audioBed: 'gentle' }, 'london'),
        music: nursery,
        sfx: false
      });
      assert.equal(info.bedId, 'london-bridge-is-falling-down.ogg');
      assert.equal(info.sfx, false);
      const duration = await probeDuration(out);
      assert.ok(duration > 0.8 && duration < 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('marks vocal-containing nursery tracks so spoken TTS skips them as a bed', async () => {
    const twinkle = await resolveNurseryAudio('twinkle-twinkle-little-star.ogg');
    const lamb = await resolveNurseryAudio('mary-had-a-little-lamb.ogg');
    assert.equal(twinkle.vocals, true);
    assert.equal(lamb.vocals, true);
  });

  it('marks a whoosh point at every shot change after the start', () => {
    assert.deepEqual(cutTimes([
      { duration: 8, shots: [{ duration: 4 }, { duration: 4 }] },
      { duration: 3 }
    ]), [4, 8]);
  });
});
