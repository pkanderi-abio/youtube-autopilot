#!/usr/bin/env node
// Reads the real backend state - channel config, publish history, and
// recent GitHub Actions runs (via `gh`, must be authenticated) - and
// writes data.json for index.html to fetch. Re-run this whenever you
// want the dashboard to reflect the latest state; there's no server,
// so "live" here means "as of the last time this ran."
import { readFile, writeFile } from 'fs/promises';
import { execSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.join(__dirname, '..', 'backend');
const WORKFLOW_PATH = path.join(__dirname, '..', '.github/workflows/pipeline.yml');
const FALLBACK_CRONS = ['0 14,22 * * *', '0 13 * * *'];

function ghJson(args) {
  return JSON.parse(execSync(`gh ${args}`, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }));
}

function ghRaw(args) {
  try {
    return execSync(`gh ${args}`, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  } catch {
    return '';
  }
}

async function loadChannels() {
  const raw = await readFile(path.join(BACKEND, 'config/channels.json'), 'utf8');
  return JSON.parse(raw).channels;
}

async function loadHistory(channelId) {
  try {
    const raw = await readFile(path.join(BACKEND, `data/history-${channelId}.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return { usedTopics: [], videos: [] };
  }
}

// Written by scripts/fetch-analytics.js on its own daily schedule
// (.github/workflows/analytics.yml) via the YouTube Data API. Absent
// entirely until that workflow has run at least once, which is the
// normal state right after this feature ships - handled as "no
// analytics yet" rather than an error.
async function loadAnalytics(channelId) {
  try {
    const raw = await readFile(path.join(BACKEND, `data/analytics-${channelId}.json`), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function daysAgo(iso) {
  return (Date.now() - new Date(iso).getTime()) / 86400000;
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findChannelJob(jobs, channelId, preferredFormat = '') {
  const id = escapeRegExp(channelId);
  if (preferredFormat) {
    const exact = (jobs || []).find((j) => new RegExp(`\\(${id},\\s*${escapeRegExp(preferredFormat)}\\)`).test(j.name || ''));
    if (exact) return exact;
  }
  return (jobs || []).find((j) => new RegExp(`\\(${id}(?:,|\\))`).test(j.name || '')) || null;
}

function parseCronField(field, min, max) {
  if (field === '*') return null;
  const values = new Set();
  for (const part of field.split(',')) {
    const stepSplit = part.split('/');
    const step = stepSplit[1] ? Number(stepSplit[1]) : 1;
    const range = stepSplit[0];
    if (range === '*') {
      for (let v = min; v <= max; v += step) values.add(v);
    } else if (range.includes('-')) {
      const [lo, hi] = range.split('-').map(Number);
      for (let v = lo; v <= hi; v += step) values.add(v);
    } else {
      values.add(Number(range));
    }
  }
  return values;
}

// Reads active cron schedules from .github/workflows/pipeline.yml and drops
// formats paused in channels.json (formats.<format>.publish === false).
export async function loadActiveCrons(channels) {
  try {
    const yml = await readFile(WORKFLOW_PATH, 'utf8');
    const channelMap = new Map(channels.map((c) => [c.id, c]));
    const crons = [];
    for (const match of yml.matchAll(/'([^']+)'\)\s*jobs='(\[[^\n]*\])'/g)) {
      const expr = match[1];
      let targets = [];
      try { targets = JSON.parse(match[2]); } catch { continue; }
      const active = targets.some(({ channel: id, format }) => {
        const ch = channelMap.get(id);
        return ch && ch.formats?.[format]?.publish !== false;
      });
      if (active) crons.push(expr);
    }
    if (crons.length) return crons;
  } catch {
    // Fall back to known active defaults if the workflow file is unavailable.
  }
  return FALLBACK_CRONS;
}

// Parses standard 5-field cron expressions ("m h dom mon dow") into the next
// few UTC run timestamps across all active schedules.
export function nextCronRuns(cronExprs, count = 4, now = new Date()) {
  const list = Array.isArray(cronExprs) ? cronExprs : [cronExprs];
  const parsed = list.map((expr) => {
    const [minutePart, hourPart, , , dowPart = '*'] = expr.trim().split(/\s+/);
    const minutes = [...(parseCronField(minutePart, 0, 59) || [0])].sort((a, b) => a - b);
    const hours = [...(parseCronField(hourPart, 0, 23) || Array.from({ length: 24 }, (_, i) => i))].sort((a, b) => a - b);
    const dows = parseCronField(dowPart, 0, 7);
    if (dows && dows.has(7)) dows.add(0);
    return { minutes, hours, dows };
  });

  const results = new Set();
  for (let dayOffset = 0; dayOffset < 14 && results.size < count * 2; dayOffset++) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset));
    const dow = day.getUTCDay();
    for (const { minutes, hours, dows } of parsed) {
      if (dows && !dows.has(dow)) continue;
      for (const h of hours) {
        for (const m of minutes) {
          const candidate = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m, 0));
          if (candidate.getTime() > now.getTime()) results.add(candidate.toISOString());
        }
      }
    }
  }
  return [...results].sort().slice(0, count);
}

function loadRecentRuns(limit) {
  try {
    return ghJson(
      `api repos/{owner}/{repo}/actions/workflows/pipeline.yml/runs --jq '.workflow_runs[:${limit}] | map({id, status, conclusion, created_at, html_url})'`
    );
  } catch (err) {
    console.warn('[build-data] could not fetch workflow runs:', err.message);
    return [];
  }
}

function loadJobsForRun(runId) {
  try {
    return ghJson(
      `api repos/{owner}/{repo}/actions/runs/${runId}/jobs --jq '.jobs | map({id, name, status, conclusion})'`
    );
  } catch {
    return [];
  }
}

const STAGE_NAMES = [
  'Discover topic', 'Generate script', 'Optimize SEO', 'Generate voiceover',
  'Generate AI visuals', 'Render video', 'Generate thumbnail', 'Upload YouTube'
];

// Parses real "[N/8] ..." progress markers out of a job's raw log into
// per-stage status - this is the actual last run's progression, not a
// simulation.
function parseStages(log) {
  const stages = STAGE_NAMES.map((name, i) => ({ step: i + 1, name, status: 'pending', detail: '' }));
  for (const line of log.split('\n')) {
    const stepMatch = line.match(/\[(\d)\/8]\s*(.+?)\.\.\.\s*$/);
    if (stepMatch) {
      const idx = Number(stepMatch[1]) - 1;
      if (idx > 0 && stages[idx - 1].status === 'running') stages[idx - 1].status = 'done';
      if (stages[idx]) stages[idx].status = 'running';
    }
    const arrowMatch = line.match(/->\s*(.+)$/);
    if (arrowMatch) {
      const runningIdx = stages.map(s => s.status).lastIndexOf('running');
      if (runningIdx >= 0) stages[runningIdx].detail = arrowMatch[1].trim().slice(0, 90);
    }
    if (/FAILED:/.test(line)) {
      const runningIdx = stages.map(s => s.status).lastIndexOf('running');
      if (runningIdx >= 0) {
        stages[runningIdx].status = 'failed';
        stages[runningIdx].detail = line.split('FAILED:')[1]?.trim().slice(0, 120) || 'failed';
      }
    }
    if (/published:/.test(line)) {
      stages[stages.length - 1].status = 'done';
    }
  }
  return stages;
}

function loadJobLog(jobId) {
  return ghRaw(`api repos/{owner}/{repo}/actions/jobs/${jobId}/logs`);
}

async function build() {
  const channels = await loadChannels();
  const recentRuns = loadRecentRuns(15);

  const channelData = [];
  for (const channel of channels) {
    const history = await loadHistory(channel.id);
    const videos = [...history.videos].sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
    const videosLast7Days = videos.filter(v => daysAgo(v.publishedAt) <= 7).length;
    const videosLast30Days = videos.filter(v => daysAgo(v.publishedAt) <= 30).length;

    const analytics = await loadAnalytics(channel.id);
    const statsByUrl = new Map((analytics?.videos || []).map(v => [v.url, v]));
    const totalViews = analytics ? analytics.videos.reduce((sum, v) => sum + (v.viewCount || 0), 0) : null;
    const totalLikes = analytics ? analytics.videos.reduce((sum, v) => sum + (v.likeCount || 0), 0) : null;
    const topVideo = analytics?.videos?.length
      ? [...analytics.videos].sort((a, b) => (b.viewCount || 0) - (a.viewCount || 0))[0]
      : null;

    let stages = STAGE_NAMES.map((name, i) => ({ step: i + 1, name, status: 'pending', detail: '' }));
    let lastRunConclusion = null;
    let lastRunUrl = null;
    for (const run of recentRuns) {
      const job = findChannelJob(loadJobsForRun(run.id), channel.id, channel.format);
      if (job) {
        lastRunConclusion = job.conclusion || job.status;
        lastRunUrl = run.html_url;
        const log = loadJobLog(job.id);
        if (log) stages = parseStages(log);
        break;
      }
    }

    channelData.push({
      id: channel.id,
      name: channel.name,
      niche: channel.niche,
      format: channel.format,
      visualStyle: channel.contentStyle === 'babyLearning' ? 'Free illustrations' : 'Free stock & illustrations',
      madeForKids: Boolean(channel.madeForKids),
      totalVideos: videos.length,
      videosLast7Days,
      videosLast30Days,
      lastPublished: videos[0] || null,
      recentVideos: videos.slice(0, 6).map(v => ({ ...v, stats: statsByUrl.get(v.url) || null })),
      lastRunConclusion,
      lastRunUrl,
      stages,
      analyticsFetchedAt: analytics?.fetchedAt || null,
      totalViews,
      totalLikes,
      topVideo
    });
  }

  const activeCrons = await loadActiveCrons(channels);
  const data = {
    generatedAt: new Date().toISOString(),
    revenueNote: 'Revenue ($) is not shown - no ad-payout integration exists. View/like counts below ARE real, pulled via the YouTube Data/Analytics APIs by scripts/fetch-analytics.js.',
    channels: channelData,
    nextScheduledRuns: nextCronRuns(activeCrons, 6),
    recentActivity: recentRuns.slice(0, 8).map(r => ({
      id: r.id,
      createdAt: r.created_at,
      status: r.status,
      conclusion: r.conclusion,
      url: r.html_url
    }))
  };

  await writeFile(path.join(__dirname, 'data.json'), JSON.stringify(data, null, 2));
  console.log(`Wrote frontend/data.json (${channelData.length} channels, ${data.recentActivity.length} recent runs)`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  build().catch((err) => {
    console.error('[build-data] failed:', err);
    process.exit(1);
  });
}
