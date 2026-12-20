// Produce one of three hand-authored episodes, using the regular channel voice and upload path.
import 'dotenv/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import {
  readFile,
  copyFile,
  mkdtemp,
  rm,
  mkdir,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  loadChannel,
  publishToYoutube,
  assertFreshTitle,
  buildGateInputs,
} from '../src/run-pipeline.js';
import { loadHistory } from '../src/lib/state.js';
import { generateVoice } from '../src/steps/4-voice.js';
import { FFMPEG } from '../src/lib/ffmpeg.js';
import { assessGate } from '../src/lib/quality.js';
import { MOCK } from '../src/lib/llm.js';

const [id, ...flags] = process.argv.slice(2);
const live = flags.includes('--publish');
const local = flags.includes('--local-wav');
const root = path.resolve('examples/studio');
const episodes = JSON.parse(
  await readFile(path.join(root, 'episodes.json'), 'utf8'),
);
if (!Object.hasOwn(episodes, id))
  throw Error('Use channel1, channel2 or channel3');
if (flags.some((f) => !['--publish', '--local-wav'].includes(f)))
  throw Error('Unknown option');
const channel = await loadChannel(id, 'short');
const history = await loadHistory(id);
const seo = episodes[id];
if (live) {
  if (
    MOCK ||
    local ||
    process.env.DRY_RUN === '1' ||
    process.env.STOCK_FIXTURE === '1' ||
    channel.publish === false
  )
    throw Error('Preview only');
  assertFreshTitle(seo.title, history);
  for (const key of [
    'YT_CLIENT_ID',
    'YT_CLIENT_SECRET',
    channel.refreshTokenEnv,
  ])
    if (!process.env[key]) throw Error('Missing ' + key);
}
const work = await mkdtemp(path.join(tmpdir(), 'studio-'));
const outDir = path.resolve('out', id, 'studio');
const base = path.join(outDir, id);
try {
  const text = await readFile(path.join(root, id + '.txt'), 'utf8');
  const scenes = text
    .trim()
    .split(/\r?\n/)
    .map((narration) => ({ narration }));
  const script = { scenes };
  if (!local) await generateVoice(channel, script, work);
  for (const [i, scene] of scenes.entries()) {
    const name = id + '-' + i + '.wav';
    await copyFile(
      local ? path.join(root, name) : scene.audioPath,
      path.join(work, name),
    );
  }
  await writeFile(path.join(work, id + '.txt'), text);
  await promisify(execFile)(
    process.execPath,
    [path.join(root, 'render.js'), id],
    {
      cwd: work,
      env: { ...process.env, FFMPEG_PATH: FFMPEG },
    },
  );
  const {seconds: expected, rendered} = JSON.parse(
    await readFile(path.join(work, id + '-render.json'), 'utf8'),
  );
  const videoPath = path.join(work, id + '.mp4');
  // Every frame was drawn by the episode renderer. An incomplete render fails above.
  const plan = { scenes: scenes.map((s, index) => ({ index })) };
  const illustrated = {
    scenes: scenes.map((_,i) => ({
      imagery: rendered[i]?.colors >= 5 && rendered[i].frames > 0 ? 'real' : 'missing',
      relevant: rendered[i]?.index === i,
    })),
  };
  const inputs = await buildGateInputs(illustrated, plan, expected, videoPath);
  const gate = assessGate(inputs);
  if (!gate.ok || inputs.videoSeconds > 175)
    throw Error('Studio quality check failed ' + gate.reasons.join(', '));
  await mkdir(outDir, { recursive: true });
  for (const suffix of ['.jpg', '-B.jpg', '.mp4', '.srt'])
    await copyFile(path.join(work, id + suffix), base + suffix);
  await writeFile(
    base + '.json',
    JSON.stringify(
      {
        ...seo,
        madeForKids: channel.madeForKids,
        containsSyntheticMedia: true,
      },
      null,
      2,
    ),
  );
  console.log(channel.name, inputs.videoSeconds + 's', base + '.mp4');
  if (live)
    await publishToYoutube(
      channel,
      history,
      { topic: seo.title, pillar: seo.pillar },
      seo,
      script,
      { id: 'illustrated' },
      {
        videoPath,
        thumbnail: { primary: base + '.jpg', variantB: base + '-B.jpg' },
        outDir,
      },
    );
} finally {
  await rm(work, { recursive: true, force: true });
}
