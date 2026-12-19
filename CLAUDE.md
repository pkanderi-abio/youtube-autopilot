# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project overview

- **`backend/`** — scheduled pipeline that makes **AI-generated videos**
 and publishes them with **no human review**, at **no cost**. Gemini's free
 tier is the only model provider: topic → storyboard script → SEO → edit
 plan → per-scene Edge voice → free stock/illustration visuals → ffmpeg
 render of that plan → thumbnail → YouTube upload. Requires `GEMINI_API_KEY`.
  Three channels (`channel1` TeslaTravel facts, `channel2` Storytime Fables
  toddler habit stories drawn with our own cartoon cast, `channel3` History Unearthed long-form documentaries
  whose daily Shorts tease the newest long), each on its own cron.
  `analytics.yml` pulls view counts daily into `data/analytics-<id>.json`,
  which topic selection reads.
- **`frontend/`** — static dashboard; `build-data.js` reads channels.json,
  history files and `gh api` run logs (parses the `[N/8] ...` / `-> ...` /
  `published:` log markers — keep their shape).

Repo is public so Actions minutes are free; cron cadence is about content
pacing, not compute.

## Commands (Node 20, ES modules, run from `backend/`)

```bash
npm install
npm run mock -- channel1 short            # offline: placeholder AI, no upload (best smoke test)
npm run dry-run -- channel1 long          # real AI, output in out/, no upload
npm run run -- channel2 short             # real AI + publish
node src/run-pipeline.js channel2 long --dry-run "--topic=Humpty Dumpty"
npm run get-token | npm run fetch-analytics
```

No linter. Run `npm test`, then validate a change with `npm run mock` for all
three channels and look at frames from `out/`.

## Providers

| | Provider |
|---|---|
| LLM (topic, script, SEO, fact-check, edit plan, relevance) | Gemini chat completions (free tier), `FREE_MODELS` in order, `gemini-3.5-flash-lite` first (`GEMINI_MODEL` goes ahead of them) |
| Visuals | Free only: Pexels/Pixabay/Commons/Openverse/NASA stock, title cards (`freeVisuals.js`). `visualStyle: "cartoon"` channels (channel2) draw each scene from the script's `cartoon` spec with an original SVG cast (`cartoon.js`). No paid image or video model |
| Voice | Edge TTS (msedge-tts) only — an Edge outage fails the run |
| Edit execution | ffmpeg. Invalid model JSON falls back to the deterministic cut, not another model |

`GEMINI_API_KEY` is required unless `MOCK_AI=1`. The free tier limits requests
and tokens per minute and requests per day, shared by local dry runs and CI: per-minute 429s and
overloads are retried (4 attempts), then the next model is asked. The daily
limit is per model (20 for `gemini-3.8-flash`), so a spent model is skipped for
the rest of the run. Billing blocks, or every model spent, fail the run. A failed dry run keeps its
answers in `out/<channel>/resume-<format>.json`, and the same command resumes
from them (`--fresh` starts over); publishing runs never reuse answers. Don't raise scene counts
or `maxTokens` without checking a long-form dry run still fits the daily
request limit across all channels.

## Architecture

```
1-topic      topicPool (LRU, ~60%-of-pool cooldown via sourcePoolItem) + optional trends
2-script     { visualBible, scenes:[{narration, visual}] }  short: 1 call;
             long: outline + 6 section calls with previous tail
3-seo        title/description/tags/hashtags/thumbnailText/commentCta + guards
4-voice      Edge TTS for each scene the edit kept; pause comes from the plan
5-visuals    free stock clips/photos per kept scene, or cartoon.js scenes
             (place/cast/mood/prop/count/caption spec, cast bobs in a clip)
6-render     edit plan order/cuts/fades. Real clips are fit or looped to the
             voice. Camera moves only if that scene has no clip.
             Invalid plan → rotating cameras, hard cuts, 0.3s pauses
7-thumbnail  sharp + SVG text on the opening scene's picture; A/B variants → CI artifact
8-upload     videos.insert (containsSyntheticMedia: true) + thumbnail/playlist/comment
```

History: `data/history-<id>.json` (`usedTopics`, `videos[{title,url,format,
publishedAt,sourcePoolItem?}]`), shared by both formats of a channel.

## Lessons that shaped the code — don't regress these

- **Fail loud, never ship broken content.** No templated fallback script;
  no silent placeholder visuals (a missing Pexels key once produced weeks of
  2-colour gradient videos). Every provider chain ends in a thrown error.
  The quality gate fails a video that is mostly title cards.
- **Shared words are not a picture match.** Keyword overlap only shortlists.
  Auto-accepting it put a newspaper's rail disaster page in a Roman concrete
  video. The model must approve every picture twice, by its
  text and then by looking at the crop viewers see. Its "no" is final.
- **Ask models for indices, not echoed text.** Topic selection returns
  `sourceIndex`; echoing the candidate string broke the cooldown whenever
  the model paraphrased.
- **Pool candidates get no "invent something else" escape hatch** — the
  model used to freelance unrelated topics.
- **A single prompt example becomes the default output** (the "baby playing
  with toys" thumbnail on a Little Bo Peep video). Vary or omit examples.
- **Long-form is written in sections**; one big ask undershoots. Word floors:
  short 90, long 650; looped/repeated narration is retried, then aborts.
- **Near-duplicate titles** are caught by word-overlap against the last 15
  titles (`titleTooSimilar`) plus `titleLooksVague`; up to 2 rewrites.
- **Nursery audio matches `sourcePoolItem`**, never the reworded topic.
- **After `videos.insert` the video is live** — everything after it is
  warn-and-continue so history is never lost.
- **History merge** (`scripts/merge-and-push-history.js`) resets to remote
  and re-merges idempotently. Do not "fix" it back to `git pull --rebase`.
- **Static visuals read as frozen video** — every shot moves. The edit plan
  picks the camera move. There is no paid image or video model.
- **No apt-get in CI.** sharp and ffmpeg-static ship prebuilt binaries; text
  uses DejaVu Sans (preinstalled). A non-existent apt package
  (`fonts-noto-emoji`) once broke every run for 3 days. No emoji in rendered
  text. If you must add a system package, verify the exact name for the
  runner's Ubuntu release first.
- **Failures surface as a single `pipeline-failure` issue** (auto-closed on
  the next success; extra open copies are closed). Check it before assuming
  scheduled runs are healthy. The workflow concurrency group keeps two
  publishes from overlapping.

## YouTube research with TubeAlfred

When the TubeAlfred plugin is available, use its skills for any research on
these channels instead of guessing: `youtube-keyword-ideas` and
`youtube-competitor` for topics, `youtube-seo-audit` for a published video,
`youtube-sentiment` for comments, `youtube-channel-audit` and `youtube-shorts`
for channel-level questions, `youtube-transcript` to check what a video says.
Video URLs are in `data/history-<id>.json`.

- The pipeline itself never calls TubeAlfred — it stays free and Gemini-only.
- Findings go in `research/` (see `research/README.md` for layout and the
  weekly and post-publish routines).
- Research changes videos only through new `topicPool` entries, proposed in a
  PR, never pushed to `main`. Run `node scripts/check-topic-pool.js` and
  `npm test` before opening it.
- Hooks must be true as written: the topic step passes them straight to the
  model. No search-volume claims — TubeAlfred has no such data.

## Workflow scheduling

`.github/workflows/pipeline.yml`: one cron line per (channel, format) and a
matching case in the `plan` job; `workflow_dispatch` takes `channel` /
`format`. Model override via repo **variable** `GEMINI_MODEL`.

## Conventions

- ES modules; paths resolved relative to `backend/` (`path.resolve('config/...')`).
- `.env` is local only; CI uses repo secret `GEMINI_API_KEY` plus `YT_CLIENT_ID`,
 `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN_CHANNEL1/2/3`.
- Every LLM call passes a `mock` so `MOCK_AI=1` keeps the whole pipeline
 runnable offline — add one to any new call. Tests live in `backend/test` and
 must not call Gemini; `npm test` from `backend/`.
- `channels.json` `name` doesn't rename the real YouTube channel.
