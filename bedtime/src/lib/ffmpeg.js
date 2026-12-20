// Tiny promise wrappers around the bundled ffmpeg/ffprobe binaries.
// ffmpeg-static's build ships libass + freetype, so subtitle burning
// works without any apt-get step in CI.
import { spawn } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';

export const FFMPEG = process.env.FFMPEG_PATH || ffmpegStatic;
export const FFPROBE = process.env.FFPROBE_PATH || ffprobeStatic.path;

// Keep the tail of stderr only - ffmpeg can log a lot on long renders.
const MAX_PIPE_BYTES = 8192;

function appendTail(buffer, chunk) {
  const next = buffer + chunk;
  return next.length > MAX_PIPE_BYTES ? next.slice(-MAX_PIPE_BYTES) : next;
}

function run(bin, args, { quiet = true } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    let p;
    try {
      p = spawn(bin, args);
    } catch (error) {
      finish(error);
      return;
    }
    if (!p || typeof p.stdout?.on !== 'function' || typeof p.stderr?.on !== 'function') {
      finish(new Error(`${String(bin).split('/').pop() || 'child'} could not be spawned`));
      return;
    }
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => {
      stderr = appendTail(stderr, String(d));
      if (!quiet) process.stderr.write(d);
    });
    p.on('error', (error) => finish(error));
    p.on('close', (code, signal) => {
      if (code === 0) {
        finish(null, stdout);
        return;
      }
      const how = code === null ? `was killed by ${signal || 'a signal'}` : `exited ${code}`;
      finish(new Error(`${String(bin).split('/').pop()} ${how}: ${stderr.slice(-1500)}`));
    });
  });
}

export const ffmpeg = (args) => run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

export async function probeDuration(file) {
  const out = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  const d = Number(out.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`could not read duration of ${file}`);
  return d;
}

export function probeMaxVolumeDb(file) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    let p;
    try {
      p = spawn(FFMPEG, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
    } catch (error) {
      finish(error);
      return;
    }
    if (!p || typeof p.stderr?.on !== 'function') {
      finish(new Error('ffmpeg could not be spawned'));
      return;
    }
    let stderr = '';
    p.stderr.on('data', (d) => { stderr = appendTail(stderr, String(d)); });
    p.on('error', (error) => finish(error));
    p.on('close', (code, signal) => {
      if (code !== 0) {
        const how = code === null ? `was killed by ${signal || 'a signal'}` : `exited ${code}`;
        finish(new Error(`${String(FFMPEG).split('/').pop()} ${how}: ${stderr.slice(-1500)}`));
        return;
      }
      const match = stderr.match(/max_volume:\s*(-?(?:\d+(?:\.\d+)?|inf))\s*dB/i);
      if (!match) {
        finish(new Error(`could not measure loudness of ${file}`));
        return;
      }
      const raw = match[1].toLowerCase();
      finish(null, raw === '-inf' || raw === 'inf' ? -99 : Number(raw));
    });
  });
}
