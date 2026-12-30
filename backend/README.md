# YouTube Autopilot — backend

A scheduled pipeline that writes, edits, and publishes videos with no human
review, at no cost. **Gemini's free tier is the only model provider.** Pictures
are free stock footage, photos, and illustrations. Narration is Edge TTS.
ffmpeg renders the cut. The upload sets YouTube's AI-content disclosure.

```
1 topic      curated topicPool (+ optional Google Trends) → model picks and sharpens
2 script     model writes a storyboard: [{ narration, visual }] per scene
3 seo        title, description, tags, hashtags, thumbnail text, first comment
             then the fact check, then the edit plan
4 voice      Edge TTS for each scene
5 visuals    free stock clips, photos, or illustrations for each scene
6 render     ffmpeg fits clips to the voice and moves the camera over stills
7 thumbnail  the opening scene's picture + text
8 upload     YouTube Data API, AI disclosure, playlist, first comment
```

Voice is made one scene at a time, so each picture stays on screen for exactly
that scene's narration plus a short pause.

## Setup

### 1. Gemini API key (required, free)

1. Create a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. Add it as the repo secret `GEMINI_API_KEY`.
3. Optional: set the repo **variable** `GEMINI_MODEL` to try another model
   first. The default order is `FREE_MODELS` in `src/lib/gemini.js`, starting
   with `gemini-3.5-flash-lite`. Pick one with a free tier.

Google may use free-tier prompts and answers to improve its products, and
people may review them. This pipeline only sends video topics, scripts, stock
photos with their titles, and its own past titles.

### 2. Stock picture keys (free)

Create keys at [pexels.com/api](https://www.pexels.com/api/) and
[pixabay.com/api/docs](https://pixabay.com/api/docs/) and add them as the repo
secrets `PEXELS_API_KEY` and `PIXABAY_API_KEY`. The pipeline runs without them,
but finds fewer pictures, and long videos can then fail the quality gate.

### 3. YouTube (once per channel)

1. In a Google Cloud project, enable **YouTube Data API v3** and **YouTube
   Analytics API**.
2. Create an OAuth client of type **Desktop app**.
3. Run `cp .env.example .env` and fill in `YT_CLIENT_ID` and `YT_CLIENT_SECRET`.
   Add both as repo secrets too.
4. Run `npm install && npm run get-token`, sign in as the channel, and approve
   every permission. Save the token as the repo secret
   `YT_REFRESH_TOKEN_CHANNEL1`, `..._CHANNEL2`, or `..._CHANNEL3`.

The tokens must come from the same OAuth client as the ID and secret. A
mismatch fails the upload with `invalid_client`.

A token without `youtube.force-ssl` still uploads, but cannot post the first
comment. One without `yt-analytics.readonly` still gets view counts, but not
watch time, subscribers gained, or average percentage viewed. Run `get-token` again to
fix either.

Check current API limits and consumption in the Google Cloud project before increasing upload frequency.

### 4. Deploy

Push to GitHub. Actions minutes are free for a public repo. The schedule is in
`.github/workflows/pipeline.yml`: one cron line per channel and format, with a
matching case in the `plan` job. Only one publish runs at a time.

Each run writes a summary with the topic, pictures, quality gate, and token
use. A failed run opens one `pipeline-failure` issue, which closes itself after
the next success.

## Running locally

```bash
cd backend
npm install
npm test                                        # no network calls
npm run mock -- channel1 short                  # offline: placeholder AI, no upload
npm run dry-run -- channel1 short               # real Gemini, video in out/channel1/, no upload
npm run dry-run -- channel2 long "--topic=Baa Baa Black Sheep"
npm run dry-run -- channel3 long --fresh        # ignore answers saved by a failed dry run
npm run run -- channel1 short                   # real Gemini, and publishes
```

A failed dry run keeps the model's answers in
`out/<channel>/resume-<format>.json` for 3 days. Run the same command again to
continue from them. Publishing runs never reuse saved answers.

| Variable | Effect |
|---|---|
| `MOCK_AI=1` | Placeholder AI, no keys needed |
| `DRY_RUN=1` | Same as `--dry-run` |
| `KEEP_WORKDIR=1` | Keeps the temp folder with every picture and voice clip |
| `FORCE_FORMAT=1` | Runs a format that is paused in `channels.json` |
| `SHORT_TARGET_SECONDS` | Forces the brief Short length |
| `STOCK_FIXTURE=1`, `CI_GATE=1` | Used by the pull request check: fake pictures, real quality gate |

## Gemini limits

The free tier has limits instead of prices. They are set per Google project,
not per key, and Google shows yours at
[aistudio.google.com/rate-limit](https://aistudio.google.com/rate-limit).

- **Per minute** (requests and tokens), and when a model is overloaded: the run
  waits and tries again, up to 4 times, then asks the next model.
- **Per day** (requests, reset at midnight Pacific): each model has its own
  limit, and the run moves to the next model in the list. `gemini-3.8-flash`
  allows only 20 requests a day. The run fails when every model is used up.

A Short takes about 11 requests. A long documentary takes far more, because it
is written in sections and fact-checked in batches. All three channels and any
local dry runs share one project's limits.

Gemini always thinks before it answers, and that counts against the answer's
size limit, so the client adds 8,000 tokens of room to every request.

## Quality rules

A run fails rather than publish something broken. There is no template script.

**Fact check.** Before any voice or pictures, the model checks every scene, the
title, and the description. Wrong claims are corrected and checked again, up to
3 rounds. A scene still disputed at the end is cut. The run stops if the
problem is in the title, the description, or the opening scene, or if too
little script is left.

**Edit plan.** The model picks the scene order, camera move, transition, pause,
and overall energy. A missing scene gets the default shot. An invalid plan is
replaced by a fixed cut: script order, rotating camera moves, hard cuts, 0.3s
pauses. Sung nursery videos are never reordered.

**Quality gate.** The finished file is measured before upload. The run stops if
fewer than 80% of scenes have a relevant picture, the audio peaks below
-50 dB, or the video and voice lengths differ by more than 2.5 seconds or 12%.

**What stops a run:** a missing `GEMINI_API_KEY`, every Gemini model's
daily limit used up, Edge TTS
failing four times, a YouTube login or quota error, or a failed check above. A
failed first comment, playlist, or thumbnail only logs a warning, because the
video is already live.

## Pictures

`src/lib/freeVisuals.js` picks them and `src/lib/stock.js` searches.

1. The model names each scene's subject and writes search terms for it.
2. TeslaTravel and History Uncovered search for video first, then photos, on
   Wikimedia Commons, Openverse, Pexels, Pixabay, and NASA.
3. Storytime searches safe stock clips first, then illustrations, and never NASA.
4. Scans, PDFs, locator maps, AI-generated files, and pictures that are too
   small or the wrong shape are dropped.
5. The model checks every remaining picture against the line being spoken, and
   only approved ones are used. It first reads the title, description, and
   categories, then looks at the picture as viewers will see it, cropped.
6. A scene with nothing approved gets another search: a simpler subject, then
   the original subject with more stills, then a different photographable
   stand-in tied to the topic. Kids scenes retry even when the simpler subject
   is the same ordinary noun, such as flower or grass.
7. Every shot gets a different picture. If there are not enough, a shot repeats
   one approved for the same scene or subject. A scene with nothing at all
   repeats another scene's picture, or gets a blank card if it comes first. Both
   count against the quality gate.

A site that answers 429 is skipped for a while. Commons and Openverse results
are limited to CC0, public domain, CC BY, and CC BY-SA, and the credits that
those licenses need go in the video description.

## Channels — `config/channels.json`

| Channel | Schedule (UTC) |
|---|---|
| `channel1` TeslaTravel, surprising facts | Short daily at 14:00 and 22:00. Long Mon, Wed, Fri at 17:00 |
| `channel2` Rainbow Little Learners, toddlers | Short daily at 13:00. Long Wed, Sat, Sun at 14:00 |
| `channel3` History Uncovered, documentaries | Long Tue/Thu/Sat at 16:00. Short daily at 19:00 |

| Field | Meaning |
|---|---|
| `id`, `name`, `niche` | Identity, and what the model writes about. `name` does not rename the real channel |
| `format` | Default format: `short` (vertical) or `long` (16:9) |
| `formats` | Per-format overrides. `long.publish: false` pauses longs |
| `longLimits` | Length of a long: sections, word floor |
| `shortsTrailLong` | Each Short teases the newest long video |
| `pillars` | `{ id, label, share, search, playlistId }`. Shares add up to 1. Uploads join the pillar's playlist when `playlistId` is set |
| `topicPool` | `{ topic, pillar, hook, season? }`. `season: "december"` limits a topic to that month |
| `useLiveTrends` | Also offer daily Google Trends topics |
| `voice`, `voiceRate` | Edge TTS voice and speed |
| `audioBed` | Quiet background sound: `tech`, `gentle`, or `none`. Generated by this repo, no license needed |
| `contentStyle: "babyLearning"` | Toddler content rules |
| `madeForKids` | YouTube's made-for-kids flag |
| `brandColorB` | Thumbnail accent colour |
| `refreshTokenEnv`, `categoryId`, `tags`, `playlistId` | YouTube upload settings |

Storytime plays a real public-domain recording when the topic matches one in
`audio/nursery-manifest.json`, with illustrations that follow the rhyme.

### Choosing topics

Step 1 picks the pillar furthest below its share, then a topic from it. A topic
is used at most twice in 75 days, and retired after 3 uses if its median is
under 25 views at 7 days. A second video on a topic is titled Part N.

The model writes 3 titles and fixed rules pick one. Shorts alternate between
the normal length and a 25–35 second version.

On the first of each month `pool-refresh.yml` writes new topic ideas to
`data/pending-pool-<channel>.json`. They are not used until someone copies them
into `topicPool`.

### History Uncovered

This channel is built for long videos of about 11 minutes, because long videos
earn more than Shorts and can carry mid-roll ads past 8 minutes. Its Shorts
tease the newest documentary. Links in Shorts descriptions are not clickable,
so set **Related video** on each teaser by hand in YouTube Studio.

Its runs are skipped until the `YT_REFRESH_TOKEN_CHANNEL3` secret exists.

## Files

```
src/run-pipeline.js       runs the 8 stages; the dashboard reads its log markers
src/steps/1-topic.js      topic choice
src/steps/2-script.js     storyboard script (short: 1 request, long: outline + sections)
src/steps/3-seo.js        title, description, tags
src/steps/fact-check.js   fact check before anything is rendered
src/steps/4-voice.js      narration per scene
src/steps/5-visuals.js    pictures per scene
src/steps/6-render.js     ffmpeg render
src/steps/7-thumbnail.js  thumbnail and its A/B variant
src/steps/8-upload.js     YouTube upload, playlist, first comment
src/lib/gemini.js         Gemini client: retries, limits, token counts
src/lib/llm.js            JSON answers, JSON repair, mock mode
src/lib/llmCache.js       resume for failed dry runs
src/lib/editPlan.js       edit plan and the fixed fallback cut
src/lib/freeVisuals.js    search terms and picture choice
src/lib/stock.js          stock site searches and license rules
src/lib/relevance.js      does a picture match its scene
src/lib/quality.js        the quality gate
src/lib/poolPolicy.js     topic reuse and retirement rules
src/lib/audioBed.js       background sound
src/lib/nurseryAudio.js   sung recordings
scripts/                  YouTube login, analytics pull, topic ideas, history merge
test/                     tests; none of them call Gemini
```
