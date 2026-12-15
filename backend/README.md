# YouTube Autopilot — backend

A scheduled pipeline that writes, edits, and publishes a video with no human
review. **Grok (xAI) is the only model provider**: topic, script, SEO,
the edit decision, scene stills, a motion clip from each still, and the long-form thumbnail still. Narration
is Edge TTS. ffmpeg renders the cut Grok asked for. YouTube upload sets the
AI-content disclosure flag.

```
1 topic      curated topicPool (+ optional Google Trends) → Grok picks + sharpens
2 script     Grok writes a STORYBOARD: [{ narration, visual prompt }] per scene
3 seo        title / description / tags / hashtags / thumbnail text / first comment
4 voice      Edge neural TTS per scene the edit kept (exact durations)
5 visuals    one xAI still per kept scene, then a Grok Imagine clip from that still
6 render     ffmpeg plays each clip to the voice; camera moves only if the clip is missing
7 thumbnail  hook still on shorts; one extra xAI still on long videos + sharp text
8 upload     YouTube Data API, AI-content disclosure, playlist, first comment
```

Because voice is synthesized **per scene**, each image stays on screen for
that scene's narration plus the breath the edit plan chose.

## What Grok controls

Before any still is generated, Grok returns a structured edit plan. Every
scene index has to be covered. If the plan omits one, that scene is filled
with the default shot (rotating camera, hard cut, 0.3s breath) and the rest
of the plan is kept. An invalid plan is discarded and the historical
deterministic cut is used instead: scenes in script order, the six camera
moves rotating, hard cuts, 0.3s breaths, caption chunks of 3 words (vertical)
or 6 (horizontal). There is no second model. A sung nursery video still
cannot be reordered.

| Decision | What the renderer does |
|---|---|
| Scene selection and order | Keeps and orders the stills and the matching voice lines. A sung nursery video cannot be reordered; the recording is one piece. |
| Camera | One of push-in, pull-out, pan-right, pan-left, tilt-up, push-off-centre on that still. |
| Transition | `cut`, or a fade / dip-to-black at the edges of the shot so the picture stays the same length as the voice. |
| Pause | Silence after the line (about 0.15–0.45s). |
| Picture | No burned-in captions. The voice is the only spoken track. |
| Music cue | `calm`, `steady`, or `lift`. There is no separate score to mix. The cue scales camera energy. Nursery videos already play the sung recording. |
| Motion | Each kept still is animated with Grok Imagine image-to-video. The edit plan still orders the shots and picks cuts and fades. The camera move runs only if that scene's clip fails. |
| Title, description, tags, thumbnail text | The SEO call, same as before, now on Grok. |

## Cost

Prices below are the published xAI list rates: **grok-4.7** at $2.00 / 1M
input tokens and $6.00 / 1M output tokens, **grok-imagine-image-2.0** at
$0.04 / image ([models](https://docs.x.ai/docs/models), [image guide](https://docs.x.ai/docs/guides/image-generations)).
The image models page also says generation starts at $0.02; requests ask for
`resolution: 1k`, and the number logged at the end of a run uses $0.04 so it
is an upper bound. `GROK_REASONING_EFFORT` defaults to `low` so reasoning
tokens stay small. They are billed with output tokens when xAI reports them
in `completion_tokens`.

Motion is **grok-imagine-video-1.5-lite** at **720p**
([video generation](https://docs.x.ai/developers/model-capabilities/video/generation),
[pricing](https://docs.x.ai/developers/pricing)): $0.03 per second plus $0.01
for the source still. The API allows 1–15 seconds. Each clip is the scene's
spoken length, rounded, and capped at 15s. A shorter clip is slowed up to
1.6× and then looped so it lasts as long as the voice. Shorts are 9:16 and
longs are 16:9 because the still is, and image-to-video keeps that frame.
`generate_audio` is off; Edge TTS is the soundtrack.

The flagship `grok-imagine-video-1.5` is $0.14/sec at 720p and $0.25/sec at
1080p. Lite is the default so a full video stays affordable. Set
`GROK_VIDEO_MODEL` and `GROK_VIDEO_RESOLUTION` to move up.

| Video | Text | Stills | Motion (lite, 720p) | Upper-bound total |
|---|---|---|---|---|
| Short, ~8 scenes, ~70s of clips, thumbnail reuses the hook | ~$0.04 | 8 × $0.04 | 70s × $0.03 + 8 × $0.01 | **~$2.60** |
| Long, ~36 scenes, ~7 minutes of clips, plus one thumbnail still | ~$0.12 | 37 × $0.04 | 420s × $0.03 + 36 × $0.01 | **~$14** |

A Wednesday of paid clips (3 shorts + 2 longs) is about **$36**. Tuesday and Thursday
of paid clips (3 shorts) are about **$8**. `VIDEO_MODE=stills` is paid Grok
images plus camera moves (~$0.40 / ~$1.60). `GROK_VIDEO_MAX_CLIPS` caps paid
clips. Edge TTS is not an xAI charge.

### Free motion (`VIDEO_MODE=free`)

This is the default (`videoMode` on both channels). It does not call the
image API or the video API.

| Mode | Visuals | Text (Grok) | Short total |
|---|---|---|---|
| `free` | $0. Pexels, Pixabay, then Wikimedia Commons, Openverse, and NASA. Storytime stays on illustrations. ffmpeg animates stills | about **$0.05** | **about $0.05** |
| `stills` | Grok stills, about $0.32 | about $0.05 | about $0.40 |
| `clips` | Grok stills plus Grok video | about $0.05 | about $2.60 |

One small keyword call covers every scene. Reasoning stays `low`. A week of
free shorts (14 TeslaTravel + 7 Storytime) is about **$1**, plus $0 for
pictures. The old half-and-half Storytime clips experiment is no longer the
default. Set `VIDEO_MODE` to `clips` or `stills` to turn it back on.

TeslaTravel searches video before stills. Grok names the scene's subject,
which can be a place, a vehicle, a machine, or a part (`Baarle-Nassau`,
`aircraft carrier`, `tailhook`), and writes queries that include it. A shorter
fallback is searched before a shot becomes a card. Commons text search uses
`filetype:video` and `filetype:bitmap` beside the words. A parenthesized
filetype filter matches nothing, and `filetype:webm` matches nothing either.
Wikidata P373 or the Commons sitelink supplies the category. Disambiguation
pages, family names, and video games are skipped. Category files are ranked
with the text hits by how many scene words they share, so a list of countries
does not crowd out a deck photo.

A hit is dropped when it is a PDF, DjVu, or TIFF, a page scan, an Internet
Archive book, a country list, an AI-generated file, the wrong shape, or too
small. Maps and diagrams are dropped unless the query asks for one. A closed
compound matches the spaced form (`tailhook` and `tail hook`). Category members and strong keyword matches are accepted without a model
call. Anything still uncertain goes in one video-level call on
`GROK_RELEVANCE_MODEL` (`grok-4.3` unless overridden). The call sends an id,
an 80-character title, and three categories, and the schema returns `{id, ok}`
only. A broken answer is repaired and the call is retried once; keyword overlap then
decides from the title, description, or categories, and does not require a
Commons category. The entity alone is searched before a card. A landing or
bolter query prefers an in-action photo over a museum close-up. Commons video
search logs how many webm, ogv, and mp4 files came back. There is no vision
call. A shot whose text already contains every scene word still counts when the
model says no. Otherwise a miss becomes a card. Storytime stays on illustrations and does not search NASA or stock video. With no Pixabay or Pexels key, each kids shot searches Openverse `category=illustration` and Wikimedia Commons clip art (`illustration filetype:bitmap`, plus `filetype:drawing` kept from the PNG thumb). The queries are the object in ordinary words, that object alone, then the object plus `clipart`. Style words and a second `cartoon` are removed, and a rare synonym such as kindling is searched as sticks. A later shot can reuse an illustration already accepted for the same object. An off-topic hit, a scan, or a locator map is still rejected, and the 80% gate is unchanged. Downloaded clips are cut to at most 6 seconds and
the render keeps each shot between 3 and 6 seconds.

Before upload the run measures the finished file. It aborts, and does not
publish, when fewer than 80% of scenes have a relevant photo or clip, when
the audio peaks below -50 dB, or when the video length is off from the voice
by more than 2.5 seconds or 12%. A scene counts only when a shot passed that
relevance check. The job summary lists the source, query, score, and reason
for every shot. `MOCK_AI=1` without `CI_GATE=1` still finishes so a local
mock can be all cards. The CI dry-run sets `STOCK_FIXTURE=1` and `CI_GATE=1`
and renders `channel1 short` with no upload.

Commons and Openverse keep CC0, public domain, CC BY, and CC BY-SA, and
drop NC and ND. CC BY and CC BY-SA are written into the YouTube description
with author, license, and source URL. Pexels and Pixabay do not require
attribution; they are still listed. Spoken-word captions are not burned
into the picture in any mode.

Every network call retries transient failures, including HTTP 429 from Edge
TTS, with backoff. A first comment that fails because the refresh token
lacks `youtube.force-ssl` is logged and the upload still counts. The publish
matrix does not cancel the other channel when one fails. These still stop a
run, because retrying cannot fix them: a missing `XAI_API_KEY`, an xAI 402,
Edge TTS down after four attempts, a YouTube upload that is unauthorized or
out of quota, and a video that fails the quality gate.

Create free keys at [pexels.com/api](https://www.pexels.com/api/) and
[pixabay.com/api/docs](https://pixabay.com/api/docs/), then add repo secrets
`PEXELS_API_KEY` and `PIXABAY_API_KEY`. Leave `VIDEO_MODE` unset to keep
`free`, or set the variable to `clips` or `stills`.

Clips are requested three at a time. A few seconds of 720p usually takes
under a minute; the client gives up on one clip after 8 minutes and keeps
that scene's still. A short therefore adds about **3–8 minutes**. A long
adds about **15–30 minutes**, longer if the API is slow. The workflow job
limit is 180 minutes.

Each run logs `xAI ~$X.XX (N images, Ss video ($Y.YY, model resolution), … tokens)`.

Long videos are paused on both channels (`formats.long.publish` is `false`).
The cron still fires, then the job exits before any model call. Six longs a
week at about $14 each is about **$84 a week** not spent. Set `publish` to
`true` to turn them back on, or run once with `FORCE_FORMAT=1`. With longs
paused. With the default free mode, a week of shorts is about **$1** in
Grok text and **$0** in pictures and motion. Paid `clips` mode would still
be about $47 for those same shorts.

## History Unearthed (channel3): the monetization bet

Shorts are paid from a shared pool and earn a small fraction of what a
long-form view earns, and TeslaTravel's past longs got a median of about
10 views. `channel3` is long-first instead: ~11-minute history documentaries
(`longLimits`: 9 sections, 1,350-word floor), which run past the 8-minute
mark where mid-roll ads are allowed and count toward the 4,000 watch hours
the Partner Program needs.

- Long: Tue/Thu/Sat 16:00 UTC. Short: daily 19:00 UTC.
- `shortsTrailLong`: each Short teases the newest documentary (published in
  the last 10 days that has no teaser yet) and ends by saying the full
  documentary is on the channel. Links in Shorts descriptions are not
  clickable, so for each teaser set **Related video** in YouTube Studio
  by hand. History records it as `trailerFor`.
- Visuals stay in free mode; Wikimedia Commons is strong on history. A long
  costs roughly $0.20 in Grok text.
- Both cron entries skip until the `YT_REFRESH_TOKEN_CHANNEL3` secret exists.
  The pipeline also refuses to start a real run without the channel's token,
  so no xAI credit is spent on a video that cannot be uploaded.

Setup: create the YouTube channel (any name; `name` in channels.json is
only a label), run `npm run get-token` signed in as that channel, save the
token as `YT_REFRESH_TOKEN_CHANNEL3`, then run the workflow once by hand with
channel `channel3`, format `long`.

## Topic strategy

Each pool item has a `pillar`. Step 1 picks the pillar furthest under its
target share, then a pool item from that pillar.

| Channel | Mix |
|---|---|
| TeslaTravel | How it works 30%, tiny countries and borders 25%, extreme places 20%, what-if and body 15%, animals and space 10% |
| Storytime | Count and quiz songs 40%, learning lessons 25%, public-domain rhymes 20%, seasonal and routine 15% |

A pool item can be used at most twice in 75 days. An item whose median
views at 7 days stay under 25 after 3 or more uses is retired and the run
logs that. `Jingle Bells` is December only.

Titles: Grok writes 3 candidates. A rubric prefers one number, a concrete
noun, and more than 30 characters. Storytime also wants a digit or
Which/Pick/Guess/Find, plus an exclamation mark, and "Count" is penalized
once 40% of recent titles already say it. The candidates and the winner are
stored on the history entry. A second use of the same item is titled Part N.

Shorts alternate 50/50 between the current length and a 25–35 second cut
(`brief`: about 80–100 words on TeslaTravel, 40–60 on Storytime, because
toddler speech is slower). `SHORT_TARGET_SECONDS` forces the brief length.
The variant is stored on the history entry. Visual mode is `videoMode` on
the channel, overridden by the `VIDEO_MODE` variable (`free`, `clips`, or
`stills`).

Before voice or stills, Grok fact-checks the script, title, and description.
A wrong place is corrected. A second failure aborts the run. The old
instruction that banned the word Fiji is gone. The rule is: do not attach a
fact to a place it is not about.

Storytime scripts are one mini-lesson or mini-story, not a counting loop.
Nursery lines stay public domain.

### Playlists

Each pillar has a `playlistId`. When it is non-empty, the upload is added
to that playlist (otherwise `playlistId` on the channel, if set). Create
the playlist in YouTube Studio, copy the ID from the URL
(`list=PL...`), and paste it into that pillar in `config/channels.json`.

### Monthly pool refresh

`.github/workflows/pool-refresh.yml` runs on the first of the month. Grok
proposes about 20 items per pillar, fact-checks them, and commits
`data/pending-pool-<channel>.json`. Nothing in that file is live until
someone copies the keepers into `topicPool`.

### Re-authorize YouTube

`npm run get-token` now requests `youtube.upload`, `youtube`,
`youtube.force-ssl`, and `yt-analytics.readonly` in one consent. Enable
**YouTube Analytics API** on the same Google Cloud project, run
`npm run get-token` once per channel, and replace
`YT_REFRESH_TOKEN_CHANNEL1` and `YT_REFRESH_TOKEN_CHANNEL2`. Until then,
uploads keep working and the analytics job logs one warning and skips
subscribers gained, average view percentage, and traffic source. The
force-ssl scope is what the first comment needs. A token minted without
it still uploads.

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
| `GROK_RELEVANCE_MODEL` | `grok-4.3` | The one relevance check. Cheapest public text model ($1.25 / $2.50 per 1M). No mini model is on the price list |
| `GROK_IMAGE_MODEL` | `grok-imagine-image-2.0` | Scene stills and the long-form thumbnail |
| `GROK_VIDEO_MODEL` | `grok-imagine-video-1.5-lite` | Image-to-video clips. `grok-imagine-video-1.5` is the flagship |
| `GROK_VIDEO_RESOLUTION` | `720p` | `480p`, `720p`, or `1080p` |
| `GROK_VIDEO_MAX_CLIPS` | `40` | Cap on clips per video. Further scenes stay on the still |
| `VIDEO_MODE` | `free` (also `channels.json` `videoMode`) | `free` uses Pexels, Pixabay, Commons, Openverse, and NASA. `clips` is paid Grok video. `stills` is paid Grok images plus camera moves |
| `GROK_REASONING_EFFORT` | `low` | `low`, `medium`, or `high` |

### 2. Google Cloud + YouTube API (per channel)

1. Google Cloud project → enable **YouTube Data API v3**.
2. OAuth client, type **Desktop app**; note Client ID/Secret.
3. `cp .env.example .env`, fill `YT_CLIENT_ID` / `YT_CLIENT_SECRET`.
4. `npm install && npm run get-token`, sign in with channel 1's account →
   repo secret `YT_REFRESH_TOKEN_CHANNEL1`. Repeat for channel 2.
5. Add `YT_CLIENT_ID` / `YT_CLIENT_SECRET` as repo secrets.

`npm run get-token` requests `youtube.upload`, `youtube`, `youtube.force-ssl`,
and `yt-analytics.readonly` together. Approve the consent screen (do not
reuse an old session that hides the new scopes) and replace that channel's
`YT_REFRESH_TOKEN_CHANNEL*` secret. Also enable the YouTube Analytics API
on the project. Without `yt-analytics.readonly`, the daily stats job skips
the audience report after one warning. Without `youtube.force-ssl`, the
upload still works and the log says the first comment failed for lack of
that scope.

Default quota (10,000 units/day) covers ~5 uploads/day (an upload ≈ 1,600
units plus thumbnail/comment/playlist calls).

### 3. Configure channels — `config/channels.json`

| Field | Meaning |
|---|---|
| `id`, `name`, `niche` | identity + what Grok writes about (`name` doesn't rename the real channel) |
| `format` | default `short` (vertical, ≤ 3 min) or `long` (16:9, ~7 min) |
| `artStyle` | appended to every image prompt — the channel's visual identity |
| `captions` | ignored. Spoken-word captions are not burned into the video |
| `formats` | per-format overrides. `long.publish: false` pauses longs without deleting the cron |
| `pillars` | `{ id, label, share, search, playlistId }`. Shares should add up to 1. `playlistId` is optional |
| `topicPool` | `{ topic, pillar, hook, season? }`. `season: "december"` hides the item the rest of the year |
| `voice`, `voiceRate` | Edge TTS voice and rate. TeslaTravel uses `en-GB-SoniaNeural` at `-8%` (calm British documentary). Storytime stays on `en-US-AvaMultilingualNeural` |
| `audioBed` | `tech` (ducked synth pad, whoosh on cuts, soft click), `gentle` (pad only, for kids), or `none` |
| `madeForKids`, `contentStyle: "babyLearning"` | toddler content rules + kids flag |
| `closingStyle: "moral"` | story-lesson endings |
| `topicPool`, `useLiveTrends` | curated topics (least-recently-used first; an item waits until ~60% of the pool has been used) and/or daily trends |
| `brandColorA/B` | thumbnail accent colours |
| `refreshTokenEnv`, `categoryId`, `tags`, `playlistId` | YouTube upload settings |

Toddler channels play a **real sung public-domain recording** when the
topic matches one in `audio/nursery-manifest.json`, with AI illustrations
following the rhyme instead of narration. Grok cannot reorder those shots.

Voice is Edge TTS only. An Edge outage fails the run (the old Cloudflare
MeloTTS backup is gone). Sonia is the British female neural voice closest
to a measured documentary read; Libby is brighter and more conversational,
so Sonia is the TeslaTravel default. Change `voice` in `channels.json` to
switch.

Under the voice, ffmpeg mixes an original pad generated in
`src/lib/audioBed.js`. The tones are CC0 (written for this repo, not taken
from a recording). Tech beds duck under speech and add a short whoosh on
each cut plus a click on every other cut. The kids bed is quieter and has
no effects. Tracks rotate from the topic text. Nothing here is a paid API.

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
src/steps/5-visuals.js   xAI stills, then image-to-video clips
src/steps/6-render.js    ffmpeg: clips fit to the voice, stills get the camera move
src/steps/7-thumbnail.js sharp/SVG thumbnail, A/B variants
src/steps/8-upload.js    YouTube upload + growth actions
src/lib/xai.js           xAI chat, image, and video client, retries, cost estimate
src/lib/videoClips.js    which scenes get a clip, fit/loop, per-scene fallback
src/lib/editPlan.js      Grok edit plan, validation, deterministic fallback
src/lib/llm.js           JSON completion + repair, mock mode
src/lib/images.js        xAI stills + blank-frame check
src/lib/tts.js           Edge TTS
scripts/                 OAuth token helper, analytics pull, history merge/push
test/                    mocked xAI and edit-plan tests
```
