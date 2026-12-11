// Narration voice. Microsoft Edge neural TTS via msedge-tts (no key, unofficial
// endpoint). There is no second voice provider: if Edge is down the run fails
// rather than publishing silence or a mismatched backup voice.
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { writeFile } from 'fs/promises';
import { ffmpeg } from './ffmpeg.js';
import { MOCK } from './llm.js';
import { withRetry } from './retry.js';

const DEFAULT_VOICE = 'en-US-AndrewMultilingualNeural';
const DEFAULT_RATE = '-5%';

async function edgeOnce(text, voice, rate) {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text, { rate });
  const chunks = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('edge tts timed out')), 60_000);
    audioStream.on('data', (c) => chunks.push(c));
    audioStream.on('end', () => { clearTimeout(timer); resolve(); });
    audioStream.on('error', (e) => {
      clearTimeout(timer);
      if (/429|too many requests/i.test(String(e?.message || e))) {
        const error = new Error(`edge tts HTTP 429: ${e.message || e}`);
        error.retryable = true;
        reject(error);
        return;
      }
      reject(e);
    });
  });
  tts.close?.();
  const buf = Buffer.concat(chunks);
  if (buf.length < 1000) throw new Error('edge tts returned empty audio');
  return buf;
}

// Writes speech for `text` to outPath (mp3). Returns the provider used.
export async function synthesize(text, outPath, { voice = DEFAULT_VOICE, rate = DEFAULT_RATE } = {}) {
  if (MOCK) {
    // ~2.6 spoken words/sec, as a quiet tone so timing is realistic offline.
    const seconds = Math.max(1.5, text.split(/\s+/).length / 2.6);
    await ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=220:duration=${seconds.toFixed(2)}`,
      '-af', 'volume=0.05', '-c:a', 'libmp3lame', '-b:a', '64k', outPath]);
    return 'mock';
  }

  try {
    await withRetry(async () => {
      await writeFile(outPath, await edgeOnce(text, voice, rate));
    }, { attempts: 4, label: 'edge tts' });
    return 'edge';
  } catch (error) {
    throw new Error(`[tts] Edge TTS failed: ${error.message}`);
  }
}
