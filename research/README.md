# research/ — TubeAlfred YouTube research

Claude runs the TubeAlfred plugin's YouTube skills on a schedule and leaves its
findings here. The pipeline never calls TubeAlfred itself: it stays free and
Gemini-only. Research reaches the videos one way only — as new `topicPool`
entries in `backend/config/channels.json`, proposed in a pull request that a
human merges.

## Layout

```
research/
  reports/YYYY-MM-DD-<channel>-topics.md     weekly topic research
  reports/YYYY-MM-DD-<channel>-audit.md      post-publish SEO + comment audits
  pending/<channel>.json                     vetted topic ideas not yet in the pool
```

`pending/<channel>.json` is `{ "updated": "YYYY-MM-DD", "items": [ ...pool items, each with an "evidence" string ] }`.
Items carry the same fields as `topicPool` (`topic`, `pillar`, `hook`, plus
`audio` on channel2 and optional `season`). `evidence` is dropped when an item
moves into `channels.json`.

## Weekly topic research (Sunday evening)

For each channel in `channels.json`:

1. **youtube-keyword-ideas** on each pillar's `search` phrase and niche:
   autocomplete queries and what currently ranks, grouped by intent.
2. **youtube-competitor** against 2–4 public channels in the same niche
   (pick them from the search results; name them in the report).
3. Keep only ideas that fit a pillar, are not already in `topicPool` or
   `history-<id>.json` (`usedTopics`, `sourcePoolItem`), and can be stated
   truthfully in the `hook`. Channel2: public-domain rhymes only, and `audio`
   must be a file in `audio/nursery-manifest.json`. Channel1: defense topics
   stay factual and non-graphic, as the niche says.
4. Write the report, update `pending/<channel>.json`, add at most 5 new
   items per channel to `topicPool`, run `node scripts/check-topic-pool.js`
   and `npm test` from `backend/`, then open a PR titled
   `research: topic ideas YYYY-MM-DD`. Never push pool changes to `main`.

## Post-publish audits (Wednesday evening)

For videos in `data/history-<id>.json` published in the last 7 days (up to 3
long-form and 3 Shorts per channel, newest first):

- **youtube-seo-audit** on each long-form video.
- **youtube-sentiment** on comments for the channel's most-commented recent
  videos (skip channel2: it is made for kids, comments are off).

Write one `reports/YYYY-MM-DD-<channel>-audit.md` per channel with ranked
fixes, and call out anything that points at a pipeline change (title rules in
`src/lib/titles.js`, SEO prompt in `src/steps/3-seo.js`, description template
in `src/lib/youtubeDescription.js`). Reports only — commit them to `main`
with `[skip ci]` in the message; code changes go in a separate PR.

## Limits to respect in reports

- No search volume, ranking difficulty or demand forecasts — TubeAlfred does
  not have them. Say "appears in autocomplete" or "N of the top results".
- Shorts hooks are judged from speech only; there are no frames.
- Comment research stays public and aggregate: no names, no contact details.
