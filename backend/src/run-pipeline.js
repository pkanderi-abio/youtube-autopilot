// Orchestrator: one fully AI-generated video for one (channel, format).
//   node src/run-pipeline.js <channelId> [short|long] [--dry-run] [--topic="..."]
// A failed dry run resumes from its saved model answers; --fresh starts over.
// --dry-run (or DRY_RUN=1) renders everything but skips the YouTube upload
// and history update; output lands in backend/out/. Combine with MOCK_AI=1
// to run fully offline with placeholder AI.
//
// Log markers "[N/8] ...", "-> ..." and "published:" are parsed by
// frontend/build-data.js - keep their shape.
import 'dotenv/config';
import { checkPublisher } from './lib/publishAuth.js';
import { mkdtemp, rm, mkdir, copyFile, readFile, writeFile, appendFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import { loadHistory, saveHistory } from './lib/state.js';
import { resolveNurseryAudio, NURSERY_TARGET_DURATION } from './lib/nurseryAudio.js';
import { MOCK } from './lib/llm.js';
import { assertGeminiConfigured, setUsageStage, usage as llmUsage, usageLines } from './lib/gemini.js';
import { openCache, closeCache } from './lib/llmCache.js';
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
import { fixAllCapsTitle, titleLooksVague, titleTooSimilar } from './lib/titles.js';
import { chooseShortVariant, normalizePool } from './lib/poolPolicy.js';
import { attributionLine } from './lib/stock.js';
import {
  fitYoutubeDescription,
  uniqueSourceEntries,
  VISUAL_CREDIT_HEADER,
  VISUAL_SOURCES_PREFIX
} from './lib/youtubeDescription.js';
import { assessGate, sceneRows } from './lib/quality.js';
import { probeDuration, probeMaxVolumeDb } from './lib/ffmpeg.js';
import { pickTrailerTarget, trailerTopic } from './lib/funnel.js';

const SECONDS_PER_SUNG_SCENE = 6;

export async function loadChannel(channelId, formatOverride) {
  const { channels } = JSON.parse(await readFile(path.resolve('config/channels.json'), 'utf8'));
  const base = channels.find((c) => c.id === channelId);
  if (!base) throw new Error(`Unknown channel id: ${channelId}`);
  const format = formatOverride || base.format;
  if (!['short', 'long'].includes(format)) {
    throw new Error(`Invalid format "${format}" (expected short | long)`);
  }
  // per-format overrides: "formats": { "long": { "publish": false } }
  return { ...base, ...(base.formats?.[format] || {}), format };
}

async function writeSummary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file || !markdown) return;
  await appendFile(file, markdown.endsWith('\n') ? markdown : `${markdown}\n`);
}

export function plannedSeconds(script, plan, voice) {
  if (script.sung) return voice.duration;
  return plan.scenes.reduce((sum, item) => {
    const scene = script.scenes[item.index];
    return sum + scene.speechDuration + item.pauseSeconds;
  }, 0);
}

// Everything assessGate needs, probed from the rendered file. Returned once so
// the console log, the gate call and the summary all read the same values.
export async function buildGateInputs(script, plan, runtime, videoPath, {
  probeDurationFn = probeDuration,
  probeMaxVolumeDbFn = probeMaxVolumeDb
} = {}) {
  const videoSeconds = await probeDurationFn(videoPath);
  const maxVolumeDb = await probeMaxVolumeDbFn(videoPath);
  return {
    scenes: plan.scenes.map((item) => script.scenes[item.index]),
    audioSeconds: runtime,
    videoSeconds,
    maxVolumeDb
  };
}

// Step 1: trailer tease (funnel) -> forced topic (--topic / TOPIC) -> pool pick.
async function resolveTopic(channel, history, topicArg) {
  // TOPIC="..." (or --topic=...) forces a specific topic, e.g. for a manual run.
  const forced = topicArg || process.env.TOPIC;
  const trailer = forced ? null : pickTrailerTarget(channel, history);
  if (trailer) console.log(`[funnel] short teases the newest documentary: ${trailer.url}`);
  const forcedItem = forced ? normalizePool(channel).find((item) => item.topic === forced) : null;
  const topicInfo = trailer ? trailerTopic(trailer) : forced
    ? {
      topic: forced,
      angle: '',
      hook: forcedItem?.hook || '',
      sourcePoolItem: forcedItem ? forced : null,
      audio: forcedItem?.audio || '',
      pillar: forcedItem?.pillar || '',
      part: 1,
      trend: null
    }
    : await discoverTopic(channel, history);
  console.log('   ->', topicInfo.topic);
  return topicInfo;
}

// Step 5: fold CC BY credit and the source list into the description.
// Repeated shots used to list the same asset once per scene. A long video
// then blew past YouTube's description limit and videos.insert rejected it.
export function appendVisualAttribution(visuals, seo, script) {
  if (!visuals.sources?.length) return;
  const credited = [...new Set(visuals.sources.map(attributionLine).filter(Boolean))];
  const entries = uniqueSourceEntries(visuals.sources);
  const blocks = [];
  if (credited.length) blocks.push(`${VISUAL_CREDIT_HEADER}\n${credited.join('\n')}`);
  if (entries.length) blocks.push(`${VISUAL_SOURCES_PREFIX}${entries.join(', ')}`);
  if (blocks.length) {
    const raw = `${seo.description || ''}\n\n${blocks.join('\n\n')}`.trim();
    const fitted = fitYoutubeDescription(raw, seo.hashtags || []);
    seo.description = fitted.description;
    const shown = fitted.sources.join(', ') || fitted.credits.join('; ');
    if (shown) console.log(`[stock] ${shown}`);
    if (fitted.baseTrimmed || fitted.droppedSources || fitted.droppedCredits) {
      console.log(`[stock] description shortened to fit YouTube's 5000-byte limit (kept ${fitted.sources.length} of ${entries.length} sources, ${fitted.credits.length} of ${credited.length} credits)`);
    }
  }
  script.sources = visuals.sources;
}

// Step 8 (dry run): keep the render + both thumbnails + the plan JSON in out/.
async function saveDryRunOutputs(outDir, stamp, channel, { videoPath, thumbnail, topicInfo, seo, plan, script }) {
  await copyFile(videoPath, path.join(outDir, `${stamp}-${channel.format}.mp4`));
  await copyFile(thumbnail.primary, path.join(outDir, `${stamp}-${channel.format}-thumb-A.jpg`));
  await copyFile(thumbnail.variantB, path.join(outDir, `${stamp}-${channel.format}-thumb-B.jpg`));
  await writeFile(path.join(outDir, `${stamp}-${channel.format}.json`), JSON.stringify({
    topicInfo, seo, edit: plan, script
  }, null, 2));
  console.log(`   -> saved to out/${channel.id}/${stamp}-${channel.format}.mp4`);
}

export function assertFreshTitle(title, history) {
  const key = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!key(title) || history.videos.some(v => key(v.title) === key(title))) {
    throw new Error('Missing or duplicate title. Select a different story before publishing.');
  }
}

// Step 8 (live): upload, then record the published video in history.
export async function publishToYoutube(channel, history, topicInfo, seo, script, shortVariant, { videoPath, thumbnail, outDir }) {
  const pillarPlaylist = (channel.pillars || []).find((p) => p.id === topicInfo.pillar)?.playlistId;
  const upload = await uploadToYoutube({ ...channel, playlistId: pillarPlaylist || channel.playlistId }, {
    videoPath, thumbnailPath: thumbnail.primary,
    title: seo.title, description: seo.description, tags: seo.tags,
    hashtags: seo.hashtags || [], commentCta: seo.commentCta || ''
  });
  console.log('   -> published:', upload.url);
  history.usedTopics.push(topicInfo.trend || topicInfo.topic);
  history.videos.push({
    title: seo.title, url: upload.url, format: channel.format, publishedAt: new Date().toISOString(),
    ...(topicInfo.sourcePoolItem ? { sourcePoolItem: topicInfo.sourcePoolItem } : {}),
    ...(topicInfo.pillar ? { pillar: topicInfo.pillar } : {}),
    ...(topicInfo.part > 1 ? { part: topicInfo.part } : {}),
    ...(topicInfo.trailerFor ? { trailerFor: topicInfo.trailerFor.url } : {}),
    shortVariant: shortVariant.id,
    ...(script.sources ? { sources: script.sources } : {}),
    titleCandidates: seo.titleCandidates || []
  });
  await saveHistory(channel.id, history);
  // A local thumbnail copy failure must not orphan a successful upload.
  try {
    await copyFile(thumbnail.primary, path.join(outDir, `${upload.videoId}-A.jpg`));
    await copyFile(thumbnail.variantB, path.join(outDir, `${upload.videoId}-B.jpg`));
  } catch (err) { console.warn('[thumbnail] archive failed:', err.message); }
  return upload.url;
}

async function run(channelId, formatOverride, dryRun, topicArg, fresh = false) {
  // A missing key used to fall through to other providers and fail deep in
  // the run. Stop before any generation so the Actions log says why.
  const channel = await loadChannel(channelId, formatOverride);
  if (channel.publish === false && process.env.FORCE_FORMAT !== '1') {
    console.log(`[pipeline] ${channel.id} ${channel.format} is paused (formats.${channel.format}.publish is false). Set publish to true, or FORCE_FORMAT=1 for a one-off run.`);
    return;
  }
  if ((MOCK || process.env.STOCK_FIXTURE === '1') && !dryRun) throw new Error('Mock content is preview-only. Use --dry-run.');
  if (!MOCK) assertGeminiConfigured();
  if (!dryRun) {
    const id = await checkPublisher(channel);
    console.log('[preflight] verified', channel.id, id);
  }
  console.log(`[pipeline] ${channel.name} (${channel.id}, ${channel.format})${dryRun ? ' DRY RUN' : ''}${MOCK ? ' MOCK AI' : ''}`);
  const history = await loadHistory(channel.id);
  const workDir = await mkdtemp(path.join(tmpdir(), `autopilot-${channel.id}-`));
  const started = Date.now();
  let topicInfo;
  if (dryRun && !MOCK) {
    const saved = openCache(path.resolve('out', channel.id, `resume-${channel.format}.json`), { fresh });
    if (saved) console.log(`[resume] reusing up to ${saved} saved answers from the last failed dry run (--fresh starts over)`);
  }

  try {
    setUsageStage('topic');
    console.log('[1/8] discovering topic...');
    topicInfo = await resolveTopic(channel, history, topicArg);

    const nursery = channel.contentStyle === 'babyLearning'
      ? await resolveNurseryAudio(topicInfo.audio || topicInfo.sourcePoolItem || topicInfo.topic)
      : null;

    const shortVariant = chooseShortVariant(channel, history);
    channel.shortVariant = shortVariant;
    if (channel.format === 'short') console.log(`[pipeline] short variant ${shortVariant.id}`);

    setUsageStage('script');
    console.log('[2/8] generating script...');
    const sungSceneCount = channel.sungOnly && nursery
      ? Math.round((NURSERY_TARGET_DURATION[channel.format] || 50) / SECONDS_PER_SUNG_SCENE)
      : 0;
    const script = await generateScript(channel, topicInfo, { sungSceneCount });
    console.log(`   -> ${script.scenes.length} scenes${script.narration ? `, ${script.narration.split(/\s+/).length} words` : ''}`);

    setUsageStage('seo');
    console.log('[3/8] optimizing SEO...');
    const seo = await optimizeSeo(channel, topicInfo, script, history);
    console.log('   ->', seo.title);
    setUsageStage('fact');
    const prevTitle = seo.title;
    const checked = await factCheckPackage(channel, script, seo, { knownFact: topicInfo.hook });
    Object.assign(script, checked.script);
    Object.assign(seo, checked.seo);
    if (!dryRun) assertFreshTitle(seo.title, history);
    const usedNursery = nursery && (sungSceneCount > 0 || !nursery.vocals);
    if (usedNursery && nursery.license && /by/i.test(nursery.license) && nursery.sourceUrl) {
      seo.description = `${seo.description || ''}\n\nAudio attribution (${nursery.license}): ${nursery.sourceUrl}`.trim();
    }
    if (seo.title !== prevTitle) {
      seo.title = fixAllCapsTitle(seo.title);
      const recentTitles = (history.videos || []).slice(-15).map((v) => v.title);
      if (titleTooSimilar(seo.title, recentTitles) || titleLooksVague(seo.title)) {
        console.warn(`[fact] fact-checked title "${seo.title}" may be vague or similar to a recent upload`);
      }
    }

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

    console.log('[5/8] generating AI visuals...');
    const visuals = await generateVisuals(channel, script, workDir, plan, { topic: topicInfo.topic });
    const stills = Math.max(0, visuals.count - visuals.clips);
    console.log(`   -> ${visuals.count} images (${Object.entries(visuals.providers).map(([k, v]) => `${k}:${v}`).join(', ')}), ${visuals.clips} video clips${stills ? `, ${stills} animated stills` : ''}`);
    appendVisualAttribution(visuals, seo, script);

    console.log('[6/8] rendering video...');
    const videoPath = await renderVideo(channel, script, voice, workDir, plan);
    const dissolves = plan.scenes.filter((s) => s.transition !== 'cut').length;
    console.log(`   -> ${plan.source} edit, ${dissolves} dissolves, rendered ${path.basename(videoPath)}`);

    const gateInputs = await buildGateInputs(script, plan, runtime, videoPath);
    const gate = assessGate(gateInputs);
    console.log(`[gate] imagery ${gate.real}/${gate.total}, max ${gateInputs.maxVolumeDb.toFixed(1)} dB, video ${gateInputs.videoSeconds.toFixed(1)}s vs audio ${gateInputs.audioSeconds.toFixed(1)}s`);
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
      await saveDryRunOutputs(outDir, stamp, channel, { videoPath, thumbnail, topicInfo, seo, plan, script });
    } else {
      console.log('[8/8] uploading to YouTube...');
      try {
        publishedUrl = await publishToYoutube(channel, history, topicInfo, seo, script, shortVariant, { videoPath, thumbnail, outDir });
      } catch (error) {
        // An interrupted response can follow a successful insert. Never auto-replay.
        console.warn('[recovery] Check YouTube Studio for duplicates before uploading again.');
        try {
          const prefix = path.join(outDir, stamp + '-' + channel.format + '-recovery');
          await copyFile(videoPath, prefix + '.mp4');
          await writeFile(prefix + '.json', JSON.stringify({
            channel: channel.id, title: seo.title, description: seo.description,
            tags: seo.tags, hashtags: seo.hashtags
          }, null, 2));
          await copyFile(thumbnail.primary, prefix + '.jpg');
          console.warn('[recovery] Saved in out/ under the thumbnails workflow artifact.');
        } catch {
          console.warn('[recovery] Could not save all recovery files.');
        }
        throw error;
      }
    }

    const { hits } = closeCache();
    if (hits) console.log(`[resume] reused ${hits} saved answers`);
    const stages = usageLines();
    if (stages) console.log(`[usage] ${stages}`);
    console.log(`[pipeline] done in ${((Date.now() - started) / 1000).toFixed(0)}s, $0 (${[...llmUsage.models].join(' + ') || 'no model'}, ${llmUsage.requests} requests, ${llmUsage.inputTokens} in / ${llmUsage.outputTokens} out tokens, free visuals)`);
    await writeSummary([
      `### ${channel.name} (${channel.format})`,
      '',
      `- Topic: ${topicInfo.topic}`,
      `- Title: ${seo.title}`,
      `- Edit: ${plan.source}, ${plan.scenes.length} shots, energy ${plan.energy}`,
      `- Motion clips: ${visuals.clips} of ${visuals.count}`,
      `- Quality gate: ${gate.ok ? 'passed' : 'failed'} (${gate.real}/${gate.total} real scenes, max ${gateInputs.maxVolumeDb.toFixed(1)} dB, ${gateInputs.videoSeconds.toFixed(1)}s)`,
      `- Model: ${[...llmUsage.models].join(', ') || 'none'} (Gemini free tier), ${llmUsage.requests} requests`,
      stages ? `- Tokens: ${stages}` : '',
      publishedUrl ? `- Published: ${publishedUrl}` : '- Upload skipped (dry run)',
      '',
      '#### Imagery',
      '',
      sceneRows(visuals.sceneLog || [])
    ].join('\n'));
  } catch (error) {
    const { kept } = closeCache({ error, stage: llmUsage.stage });
    if (kept) console.log(`[resume] kept ${kept} answers - run the same command again to continue`);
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

// Only run the CLI when this file is the entry point (tests import the helpers).
const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || process.env.DRY_RUN === '1';
  const [channelId, formatOverride] = args.filter((a) => !a.startsWith('--'));
  const topicArg = args.find((a) => a.startsWith('--topic='))?.slice('--topic='.length);
  if (!channelId) {
    console.error('Usage: node src/run-pipeline.js <channelId> [short|long] [--dry-run] [--fresh]');
    process.exit(1);
  }
  run(channelId, formatOverride, dryRun, topicArg, args.includes('--fresh')).catch((err) => {
    console.error('[pipeline] FAILED:', err.message || err);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  });
}
