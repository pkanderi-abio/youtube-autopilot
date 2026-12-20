import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { audienceRows, rankPillars } from '../src/lib/growth.js';
import { loadHistory } from '../src/lib/state.js';
import { loadAnalytics } from '../src/lib/analytics.js';
import { median, viewsAt7Days } from '../src/lib/poolPolicy.js';
const { channels } = JSON.parse(await readFile('config/channels.json', 'utf8'));
for (const channel of channels) {
  const snapshot = await loadAnalytics(channel.id);
  const history = await loadHistory(channel.id);
  console.log('\n' + channel.name, snapshot?.fetchedAt || 'no snapshot');
  let report;
  if (process.env[channel.refreshTokenEnv]) {
    try {
      report = await audienceRows(channel);
      console.log(
        'Top 200 by views, matched to known pillars',
        report.startDate,
        report.endDate,
      );
    } catch (err) {
      console.warn('Analytics unavailable', err.message);
    }
  }
  if (!report)
    console.log(
      'Public counts only. Enable YouTube Analytics and grant yt-analytics.readonly for conversion data.',
    );
  for (const format of ['short', 'long']) {
    const rows = (snapshot?.videos || []).filter(
      (v) => v.format === format && Number.isFinite(v.viewCount),
    );
    const firstWeek = rows.map((v) => viewsAt7Days(v)).filter(Number.isFinite);
    console.log(
      format,
      'lifetime views median',
      median(rows.map((v) => v.viewCount)),
      'n=',
      rows.length,
      'day 7 median',
      median(firstWeek),
      'n=',
      firstWeek.length,
    );
    if (report) console.table(rankPillars(history.videos, format, report));
  }
}
