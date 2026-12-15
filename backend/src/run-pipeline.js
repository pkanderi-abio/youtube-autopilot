// Orchestrator: one fully AI-generated video for one (channel, format).
//   node src/run-pipeline.js <channelId> [short|long] [--dry-run] [--topic="..."]
// --dry-run (or DRY_RUN=1) renders everything but skips the YouTube upload
// and history update; output lands in backend/out/. Combine with MOCK_AI=1
// to run fully offline with placeholder AI.
//
// Log markers "[N/8] ...", "-> ..." and "published:" are parsed by
// frontend/build-data.js - keep their shape.
import 'dotenv/config';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile, appendFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

import { loadHistory, saveHistory } from './lib/state.js';
import { resolveNurseryAudio, NURSERY_TARGET_DURATION } from './lib/nurseryAudio.js';
import { assertXaiConfigured, estimatedCostUsd, setUsageStage, textModel, usage as xaiUsage, usageLines, videoModel, videoResolution } from './lib/xai.js';
import { MOCK } from './lib/llm.js';
import { planEdit } from './lib/editPlan.js';
import { discoverTopic } from './steps/1-topic.js';
import { generateScript } from './steps/2-script.js';
import { optimizeSeo } from './steps/3-seo.js';
import { generateVoice } from './steps/4-voice.js';
import { generateVisuals } from './steps/5-visuals.js';
import { renderVideo } from './steps/6-render.js';
import { generateThumbnail } from './steps/7-thumbnail.js';
import { uploadToYoutube } from './steps/8-upload.js';
import { factCheckPackage } from './steps/fact-check.js';
import { chooseShortVariant, resolveVideoMode, normalizePool } from './lib/poolPolicy.js';
import { attributionLine } from './lib/stock.js';
import { assessGate, sceneRows } from './lib/quality.js';
import { probeDuration, probeMaxVolumeDb } from './lib/ffmpeg.js';
import { pickTrailerTarget, trailerTopic } from './lib/funnel.js';

const SECONDS_PER_SUNG_SCENE = 6;

async function loadChannel(channelId, formatOverride) {
  const { channels } = JSON.parse(await readFile(path.resolve('config/channels.json'), 'utf8'));
  const base = channels.find((c) => c.id === channelId);
  if (!base) throw new Error(`Unknown channel id: ${channelId}`);
  if (formatOverride && !['short', 'long'].includes(formatOverride)) {
    throw new Error(`Invalid format "${formatOverride}" (expected short | long)`);
  }
  const format = formatOverride || base.format;
  // per-format overrides: "formats": { "long": { "captions": false } }
  return { ...base, ...(base.formats?.[format] || {}), format };
}

async function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file || !markdown) return;
  await appendFile(file, markdown.endsWith('\n') ? markdown : `${markdown}\n`);
}

function plannedSeconds(script, plan, voice) {
  if (script.sung) return voice.duration;
  return plan.scenes.reduce((sum, item) => {
    const scene = script.scenes[item.index];
    return sum + scene.speechDuration + item.pauseSeconds;
  }, 0);
}

async function run(channelId, formatOverride, dryRun, topicArg) {
  // A missing key used to fall through to other providers and fail deep in
  // the run. Stop before any generation so the Actions log says why.
  const channel = await loadChannel(channelId, formatOverride);
  if (channel.publish === false && process.env.FORCE_FORMAT !== '1') {
    console.log(`[pipeline] ${channel.id} ${channel.format} is paused (formats.${channel.format}.publish is false). Set publish to true, or FORCE_FORMAT=1 for a one-off run.`);
    return;
  }
  if (!MOCK) assertXaiConfigured();
  // A new channel without its YouTube token would spend xAI credit on a
  // video it can never upload. Stop first.
  if (!dryRun && channel.refreshTokenEnv && !process.env[channel.refreshTokenEnv]) {
    throw new Error(`Missing ${channel.refreshTokenEnv} for ${channel.id} - run \`npm run get-token\` for that YouTube channel and add it as a repo secret`);
  }
  console.log(`[pipeline] ${channel.name} (${channel.id}, ${channel.format})${dryRun ? ' DRY RUN' : ''}${MOCK ? ' MOCK AI' : ''}`);
  const history = await loadHistory(channel.id);
  const workDir = await mkdtemp(path.join(tmpdir(), `autopilot-${channel.id}-`));
  const started = Date.now();
  let topicInfo;

  try {
    setUsageStage('topic');
    console.log('[1/8] discovering topic...');
    // TOPIC="..." (or --topic=...) forces a specific topic, e.g. for a manual run.
    const forced = topicArg || process.env.TOPIC;
    const trailer = forced ? null : pickTrailerTarget(channel, history);
    if (trailer) console.log(`[funnel] short teases the newest documentary: ${trailer.url}`);
    topicInfo = trailer ? trailerTopic(trailer) : forced
      ? {
        topic: forced,
        angle: '',
        sourcePoolItem: normalizePool(channel).some((item) => item.topic === forced) ? forced : null,
        pillar: normalizePool(channel).find((item) => item.topic === forced)?.pillar || '',
        part: 1,
        trend: null
      }
      : await discoverTopic(channel, history);
    console.log('   ->', topicInfo.topic);

    const nursery = channel.contentStyle === 'babyLearning' ? await resolveNurseryAudio(topicInfo.sourcePoolItem) : null;

    const shortVariant = chooseShortVariant(channel, history);
    channel.shortVariant = shortVariant;
    if (channel.format === 'short') console.log(`[pipeline] short variant ${shortVariant.id}`);

    setUsageStage('script');
    console.log('[2/8] generating script...');
    const sungSceneCount = nursery
      ? Math.round((NURSERY_TARGET_DURATION[channel.format] || 50) / SECONDS_PER_SUNG_SCENE)
      : 0;
    const script = await generateScript(channel, topicInfo, { sungSceneCount });
    console.log(`   -> ${script.scenes.length} scenes${script.narration ? `, ${script.narration.split(/\s+/).length} words` : ' (sung track)'}`);

    setUsageStage('seo');
    console.log('[3/8] optimizing SEO...');
    const seo = await optimizeSeo(channel, topicInfo, script, history);
    console.log('   ->', seo.title);
    setUsageStage('fact');
    const checked = await factCheckPackage(channel, script, seo);
    Object.assign(script, checked.script);
    Object.assign(seo, checked.seo);

    console.log('[4/8] generating voiceover...');
    setUsageStage('edit');
    const plan = await planEdit(channel, script);
    console.log(`[edit] ${plan.source}: ${plan.scenes.length}/${script.scenes.length} shots, energy ${plan.energy}`);
    const voice = await generateVoice(channel, script, workDir, {
      nursery,
      keep: plan.scenes.map((s) => s.index)
    });
    const runtime = plannedSeconds(script, plan, voice);
    console.log(`   -> ${runtime.toFixed(1)}s via ${voice.provider}`);
    if (channel.format === 'short' && runtime > 175) {
      throw new Error(`short is ${runtime.toFixed(0)}s - over the 3-minute Shorts limit`);
    }

    const modeChoice = resolveVideoMode(channel);
    process.env.VIDEO_MODE = modeChoice;
    console.log(`[pipeline] video mode ${process.env.VIDEO_MODE}`);

    console.log('[5/8] generating AI visuals...');
    const visuals = await generateVisuals(channel, script, workDir, plan);
    const stills = Math.max(0, visuals.count - visuals.clips);
    console.log(`   -> ${visuals.count} images (${Object.entries(visuals.providers).map(([k, v]) => `${k}:${v}`).join(', ')}), ${visuals.clips} video clips${stills ? `, ${stills} animated stills` : ''}`);
    if (visuals.sources?.length) {
      const credited = [...new Set(visuals.sources.map(attributionLine).filter(Boolean))];
      const listed = visuals.sources
        .filter((source) => source.provider !== 'card')
        .map((source) => `${source.provider} ${source.kind || 'image'} ${source.id}${source.user ? ` (${source.user})` : ''}`)
        .join(', ');
      const blocks = [];
      if (credited.length) blocks.push(`Visual attribution (CC BY / CC BY-SA):\n${credited.join('\n')}`);
      if (listed) blocks.push(`Visual sources: ${listed}`);
      if (blocks.length) {
        seo.description = `${seo.description || ''}\n\n${blocks.join('\n\n')}`.trim();
        console.log(`[stock] ${listed || credited.join('; ')}`);
      }
      script.sources = visuals.sources;
    }

    console.log('[6/8] rendering video...');
    const videoPath = await renderVideo(channel, script, voice, workDir, plan);
    const dissolves = plan.scenes.filter((s) => s.transition !== 'cut').length;
    console.log(`   -> ${plan.source} edit, ${dissolves} dissolves, rendered ${path.basename(videoPath)}`);

    const videoSeconds = await probeDuration(videoPath);
    const maxVolumeDb = await probeMaxVolumeDb(videoPath);
    const gate = assessGate({
      scenes: plan.scenes.map((item) => script.scenes[item.index]),
      audioSeconds: runtime,
      videoSeconds,
      maxVolumeDb
    });
    console.log(`[gate] imagery ${gate.real}/${gate.total}, max ${maxVolumeDb.toFixed(1)} dB, video ${videoSeconds.toFixed(1)}s vs audio ${runtime.toFixed(1)}s`);
    if (!gate.ok) {
      const message = `[gate] refusing to publish: ${gate.reasons.join('; ')}`;
      const enforce = !MOCK || process.env.CI_GATE === '1';
      if (enforce) throw new Error(message);
      console.warn(`${message} (not enforced under MOCK_AI without CI_GATE=1)`);
    }

    setUsageStage('thumbnail');
    console.log('[7/8] generating thumbnail...');
    const thumbnail = await generateThumbnail(channel, script, seo, workDir);
    console.log('   ->', seo.thumbnailText || '(title words)');

    const outDir = path.resolve('out', channel.id);
    await mkdir(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let publishedUrl = '';

    if (dryRun) {
      console.log('[8/8] upload skipped (dry run)...');
      await copyFile(videoPath, path.join(outDir, `${stamp}-${channel.format}.mp4`));
      await copyFile(thumbnail.primary, path.join(outDir, `${stamp}-${channel.format}-thumb-A.jpg`));
      await copyFile(thumbnail.variantB, path.join(outDir, `${stamp}-${channel.format}-thumb-B.jpg`));
      await writeFile(path.join(outDir, `${stamp}-${channel.format}.json`), JSON.stringify({
        topicInfo, seo, edit: plan, script
      }, null, 2));
      console.log(`   -> saved to out/${channel.id}/${stamp}-${channel.format}.mp4`);
    } else {
      console.log('[8/8] uploading to YouTube...');
      const pillarPlaylist = (channel.pillars || []).find((p) => p.id === topicInfo.pillar)?.playlistId;
      const upload = await uploadToYoutube({ ...channel, playlistId: pillarPlaylist || channel.playlistId }, {
        videoPath, thumbnailPath: thumbnail.primary,
        title: seo.title, description: seo.description, tags: seo.tags,
        hashtags: seo.hashtags || [], commentCta: seo.commentCta || ''
      });
      publishedUrl = upload.url;
      console.log('   -> published:', upload.url);
      // thumbnail variants are uploaded as a CI artifact (never committed)
      await copyFile(thumbnail.primary, path.join(outDir, `${upload.videoId}-A.jpg`));
      await copyFile(thumbnail.variantB, path.join(outDir, `${upload.videoId}-B.jpg`));

      history.usedTopics.push(topicInfo.trend || topicInfo.topic);
      history.videos.push({
        title: seo.title, url: upload.url, format: channel.format, publishedAt: new Date().toISOString(),
        ...(topicInfo.sourcePoolItem ? { sourcePoolItem: topicInfo.sourcePoolItem } : {}),
        ...(topicInfo.pillar ? { pillar: topicInfo.pillar } : {}),
        ...(topicInfo.part > 1 ? { part: topicInfo.part } : {}),
        ...(topicInfo.trailerFor ? { trailerFor: topicInfo.trailerFor.url } : {}),
        shortVariant: shortVariant.id,
        videoMode: process.env.VIDEO_MODE || 'free',
        ...(script.sources ? { sources: script.sources } : {}),
        titleCandidates: seo.titleCandidates || []
      });
      await saveHistory(channel.id, history);
    }

    const cost = estimatedCostUsd();
    const videoNote = xaiUsage.videoSeconds
      ? `, ${xaiUsage.videoSeconds.toFixed(0)}s video ($${xaiUsage.videoUsd.toFixed(2)}, ${videoModel()} ${videoResolution()})`
      : (process.env.VIDEO_MODE === 'free' ? ', free visuals $0' : '');
    const stages = usageLines();
    if (stages) console.log(`[usage] ${stages}`);
    console.log(`[pipeline] done in ${((Date.now() - started) / 1000).toFixed(0)}s, xAI ~$${cost.toFixed(2)} (${xaiUsage.images} images${videoNote}, ${xaiUsage.inputTokens} in / ${xaiUsage.outputTokens} out tokens, ${textModel()})`);
    await writeSummary([
      `### ${channel.name} (${channel.format})`,
      '',
      `- Topic: ${topicInfo.topic}`,
      `- Title: ${seo.title}`,
      `- Edit: ${plan.source}, ${plan.scenes.length} shots, energy ${plan.energy}`,
      `- Motion clips: ${visuals.clips} of ${visuals.count}`,
      `- Quality gate: ${gate.ok ? 'passed' : 'failed'} (${gate.real}/${gate.total} real scenes, max ${maxVolumeDb.toFixed(1)} dB, ${videoSeconds.toFixed(1)}s)`,
      `- xAI estimate: $${cost.toFixed(2)} (${xaiUsage.images} images${videoNote}, model \`${textModel()}\`)`,
      stages ? `- Tokens: ${stages}` : '',
      publishedUrl ? `- Published: ${publishedUrl}` : '- Upload skipped (dry run)',
      '',
      '#### Imagery',
      '',
      sceneRows(visuals.sceneLog || [])
    ].join('\n'));
  } catch (error) {
    await writeSummary([
      `### ${channel.name} (${channel.format}) failed`,
      '',
      topicInfo ? `Topic: ${topicInfo.topic}` : 'Failed before a topic was chosen.',
      '',
      '```',
      String(error.message || error).slice(0, 1500),
      '```'
    ].join('\n'));
    throw error;
  } finally {
    if (process.env.KEEP_WORKDIR === '1') console.log(`[pipeline] work dir kept: ${workDir}`);
    else await rm(workDir, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run') || process.env.DRY_RUN === '1';
const [channelId, formatOverride] = args.filter((a) => !a.startsWith('--'));
const topicArg = args.find((a) => a.startsWith('--topic='))?.slice('--topic='.length);
if (!channelId) {
  console.error('Usage: node src/run-pipeline.js <channelId> [short|long] [--dry-run]');
  process.exit(1);
}
run(channelId, formatOverride, dryRun, topicArg).catch((err) => {
  console.error('[pipeline] FAILED:', err.message || err);
  if (err.stack) console.error(err.stack);
  process.exit(1);
});
