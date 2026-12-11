# YouTube Autopilot — backend

A scheduled pipeline that writes, edits, and publishes a video with no human
review. **Grok (xAI) is the only model provider**: topic, script, SEO,
the edit decision, scene stills, and the long-form thumbnail still. Narration
is Edge TTS. ffmpeg renders the cut Grok asked for. YouTube upload sets the
AI-content disclosure flag.

```
1 topic      curated topicPool (+ optional Google Trends) → Grok picks + sharpens
2 script     Grok writes a STORYBOARD: [{ narration, visual prompt }] per scene
3 seo        title / description / tags / hashtags / thumbnail text / first comment
4 voice      Edge neural TTS per scene the edit kept (exact durations)
5 visuals    one xAI still per kept scene (9:16 short, 16:9 long)
6 render     ffmpeg executes Grok's edit plan (order, camera, fades, captions)
7 thumbnail  hook still on shorts; one extra xAI still on long videos + sharp text
8 upload     YouTube Data API, AI-content disclosure, playlist, first comment
```

Because voice is synthesized **per scene**, each image stays on screen for
that scene's narration plus the breath the edit plan chose.

## What Grok controls

Before any still is generated, Grok returns a structured edit plan. The
renderer accepts it only when every index is in range, the hook and the last
scene are still there, and a short drops at most one scene (a long at most
two). An invalid plan is discarded and the historical deterministic cut is
used instead: scenes in script order, the six camera moves rotating, hard
cuts, 0.3s breaths, caption chunks of 3 words (vertical) or 6 (horizontal).
There is no second model.

| Decision | What the renderer does |
|---|---|
| Scene selection and order | Keeps and orders the stills and the matching voice lines. A sung nursery video cannot be reordered; the recording is one piece. |
| Camera | One of push-in, pull-out, pan-right, pan-left, tilt-up, push-off-centre on that still. |
| Transition | `cut`, or a fade / dip-to-black at the edges of the shot so the picture stays the same length as the voice. |
| Pause | Silence after the line (about 0.15–0.45s). |
| Captions | Words per on-screen chunk, when the channel has captions on. |
| Music cue | `calm`, `steady`, or `lift`. There is no separate score to mix. The cue scales camera energy. Nursery videos already play the sung recording. |
| Title, description, tags, thumbnail text | The SEO call, same as before, now on Grok. |

Motion clips (Kaggle LTX-Video and Pollinations video) are gone. Every shot
moves because the camera move does.

## Cost

Prices below are the published xAI list rates: **grok-4.7** at $2.00 / 1M
input tokens and $6.00 / 1M output tokens, **grok-imagine-image-2.0** at
$0.04 / image ([models](https://docs.x.ai/docs/models), [image guide](https://docs.x.ai/docs/guides/image-generations)).
The image models page also says generation starts at $0.02; requests ask for
`resolution: 1k`, and the number logged at the end of a run uses $0.04 so it
is an upper bound. `GROK_REASONING_EFFORT` defaults to `low` so reasoning
tokens stay small. They are billed with output tokens when xAI reports them
in `completion_tokens`.

| Video | Text (rough) | Stills | Upper-bound total |
|---|---|---|---|
| Short, ~8 scenes, thumbnail reuses the hook | ~$0.04 | 8 × $0.04 | **~$0.40** |
| Long, ~36 scenes + one thumbnail still | ~$0.12 | 37 × $0.04 | **~$1.60** |

A Wednesday (3 shorts + 2 longs) is about **$4.50**. Tuesday and Thursday
(3 shorts) are about **$1.20**. Edge TTS and YouTube uploads are not xAI
charges. The first real runs are the check: the pipeline prints
`xAI ~$X.XX (N images, … tokens)`.

HTTP 429 and 5xx are retried up to 4 times with backoff. HTTP 402 and any
insufficient-credit response are not retried. A missing `XAI_API_KEY` stops
the run before topic selection.

## One-time setup

### 1. xAI API key (required)

1. Create a key at [console.x.ai](https://console.x.ai).
2. Add the repo secret `XAI_API_KEY`.
3. Optional repository **variables** (empty means the default in code):

| Variable | Default | Role |
|---|---|---|
| `GROK_MODEL` | `grok-4.7` | Script, SEO, topic, edit plan |
| `GROK_IMAGE_MODEL` | `grok-imagine-image-2.0` | Scene stills and the long-form thumbnail |
| `GROK_REASONING_EFFORT` | `low` | `low`, `medium`, or `high` |

### 2. Google Cloud + YouTube API (per channel)

1. Google Cloud project → enable **YouTube Data API v3**.
2. OAuth client, type **Desktop app**; note Client ID/Secret.
3. `cp .env.example .env`, fill `YT_CLIENT_ID` / `YT_CLIENT_SECRET`.
4. `npm install && npm run get-token`, sign in with channel 1's account →
   repo secret `YT_REFRESH_TOKEN_CHANNEL1`. Repeat for channel 2.
5. Add `YT_CLIENT_ID` / `YT_CLIENT_SECRET` as repo secrets.

`npm run get-token` requests three scopes: `youtube.upload`, `youtube`, and
`youtube.force-ssl`. The force-ssl scope is what `commentThreads.insert`
needs for the pinned first comment. A refresh token minted without it still
uploads, and the log says `first comment failed … refresh token lacks the
youtube.force-ssl scope`. Fix it by running `npm run get-token` again for
that channel (the consent screen must be approved, not an existing session
that hides the new scope) and replacing that channel's
`YT_REFRESH_TOKEN_CHANNEL*` secret. Do not reuse the old token.

Default quota (10,000 units/day) covers ~5 uploads/day (an upload ≈ 1,600
units plus thumbnail/comment/playlist calls).

### 3. Configure channels — `config/channels.json`

| Field | Meaning |
|---|---|
| `id`, `name`, `niche` | identity + what Grok writes about (`name` doesn't rename the real channel) |
| `format` | default `short` (vertical, ≤ 3 min) or `long` (16:9, ~7 min) |
| `artStyle` | appended to every image prompt — the channel's visual identity |
| `captions` | burn word-chunk captions into the video |
| `formats` | per-format overrides, e.g. `{ "long": { "captions": false } }` |
| `voice`, `voiceRate` | Edge TTS voice name and rate (e.g. `"-5%"`) |
| `madeForKids`, `contentStyle: "babyLearning"` | toddler content rules + kids flag |
| `closingStyle: "moral"` | story-lesson endings |
| `topicPool`, `useLiveTrends` | curated topics (least-recently-used first; an item waits until ~60% of the pool has been used) and/or daily trends |
| `brandColorA/B` | thumbnail accent colours |
| `refreshTokenEnv`, `categoryId`, `tags`, `playlistId` | YouTube upload settings |

Toddler channels play a **real sung public-domain recording** when the
topic matches one in `audio/nursery-manifest.json`, with AI illustrations
following the rhyme instead of narration. Grok cannot reorder those shots.

Voice is Edge TTS only. An Edge outage fails the run (the old Cloudflare
MeloTTS backup is gone).

### 4. Deploy

Push to GitHub (public repo = free Actions minutes). Scheduling lives in
`.github/workflows/pipeline.yml` — one cron line per (channel, format) plus
its case in the `plan` job. Runs are serialized with a concurrency group so
two publishes cannot overlap. npm dependencies are cached. Each run writes
a step summary (topic, edit source, xAI estimate). A failing run opens one
`pipeline-failure` issue and comments on it for later failures; extra open
copies are closed. The issue closes itself after the next success.

## Running locally

```bash
cd backend
npm install
npm test                                        # mocked xAI, no network calls
npm run mock -- channel1 short                  # fully offline: placeholder AI, no upload
npm run dry-run -- channel1 short               # real Grok, writes out/channel1/*.mp4, no upload
npm run dry-run -- channel2 long "--topic=Baa Baa Black Sheep"
npm run run -- channel1 long                    # real Grok + publish
```

`KEEP_WORKDIR=1` keeps the temp folder with every scene image and voice clip.
`MOCK_AI=1` does not need `XAI_API_KEY`. A normal run does, and exits before
step 1 if the key is absent.

## Files

```
src/run-pipeline.js      orchestrator (8 stages, log markers parsed by the dashboard)
src/steps/1-topic.js     topic selection + pool cooldown
src/steps/2-script.js    storyboard script (short: 1 call, long: outline + sections)
src/steps/3-seo.js       metadata + vague/duplicate title guards
src/steps/4-voice.js     per-scene Edge TTS for the shots the edit kept
src/steps/5-visuals.js   xAI stills for those shots
src/steps/6-render.js    ffmpeg executes the edit plan
src/steps/7-thumbnail.js sharp/SVG thumbnail, A/B variants
src/steps/8-upload.js    YouTube upload + growth actions
src/lib/xai.js           xAI chat + image client, retries, cost estimate
src/lib/editPlan.js      Grok edit plan, validation, deterministic fallback
src/lib/llm.js           JSON completion + repair, mock mode
src/lib/images.js        xAI stills + blank-frame check
src/lib/tts.js           Edge TTS
scripts/                 OAuth token helper, analytics pull, history merge/push
test/                    mocked xAI and edit-plan tests
```
