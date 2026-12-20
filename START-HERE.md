# YouTube Autopilot • December 19, 2026

## Start locally

From the repository root run

```bash
cd backend
npm ci
npm test
npm run growth
```

The growth report uses saved public counts when credentials are absent. Keep .env, refresh tokens, generated media and private analytics out of Git. All six scheduled triggers remain unchanged.

## Create and publish

1. Confirm Actions is enabled and can write history to main. Check the existing Gemini, stock and YouTube secrets listed in backend/README.md. Use a separate refresh token per channel. Confirm each account in Studio. Never paste tokens into chat.
2. The existing Autopilot workflow still runs on its original UTC schedule. A manual run there can publish to every channel and format when inputs are blank. For an unpublished standard preview use `npm run dry-run -- channel1 short` from backend with the keys in your local .env. Replace the channel and format as needed.
3. For an original illustrated episode, use Actions → Illustrated Shorts → Run workflow on main. Choose one channel and leave publish unchecked. Download the studio artifact to see the MP4, thumbnails, metadata and caption file. Artifacts may be accessible to other users of this public repository. Use local previews for confidential work.
4. For a public upload select the same channel and check publish. This regenerates narration and timing with the configured Edge voice. It uses the existing uploader, synthetic media declaration, audience flag and history writer. The captions are drawn into the video. The SRT is for optional separate import. Verify processing, visibility and the selected thumbnail in YouTube Studio. If publication is interrupted, check Studio before retrying.
5. There is one scripted episode per channel in this new workflow. It stays separate from the automatic topic rotation. Changing only the script will mismatch the drawings. Update the scene code, title list and metadata together. The title check covers the most recent 200 history entries, not every possible duplicate. The artwork check measures visible color variation and scene order. A human should still check accuracy.

## Reproduce locally

Use Node 22 or 24. Run `npm ci` inside backend. With a system FFmpeg and FFprobe, `npm ci --ignore-scripts` plus FFMPEG_PATH and FFPROBE_PATH set to their absolute executable paths also works on the tested Linux host.

- `npm run studio -- channel1` generates a narrated illustrated preview under out/channel1/studio. Change the number for the other channels. It needs access to Edge speech.
- For an optional local preview voice, install piper-tts 1.9.2 in a Python environment. Download en_US-lessac-medium.onnx and its .onnx.json from [Piper](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/lessac/medium). Run `python voice.py /path/to/en_US-lessac-medium.onnx channel1` inside backend/examples/studio, then `npm run studio -- channel1 --local-wav` from backend. Supply the same number to both commands. This mode only previews. The local model uses the same synthetic voice across channels. Commercial voice rights have not been verified. Use narration cleared for your intended use.
- `MOCK_AI=1 STOCK_FIXTURE=1 CI_GATE=1 npm run dry-run -- channel1 short` checks the standard path with generated test assets. Mock and fixture runs cannot publish.
- The live upload uses a separate public API call. Preview and live runs can differ. Credentials and production quotas were not available for this review.

## What to measure next

The December 19 public snapshot has 382 video records across three channels. Among videos with a known format and view count, the lifetime medians are below. Different video ages make these descriptive only. Only three records have usable week-one measurements.

| Channel | Shorts median (sample) | Long median (sample) | Next experiment |
|---|---:|---:|---|
| TeslaTravel | 39 (135) | 9 (23) | Open with a physical puzzle. Compare an animated demonstration with a narrated stock explanation on a different, equally specific topic. |
| Rainbow Little Learners | 2 (121) | 1 (40) | Give the child one choice and time to answer. Try matching a shadow to a toy next. Keep the made-for-kids setting. |
| History Uncovered | 222 (3) | No observations | Pair a reconstruction with a longer documentary. Set its related video in Studio when available. Three Shorts cannot establish a trend. |

Run `npm run growth` weekly on a private machine. Grant yt-analytics.readonly and enable the YouTube Analytics API for each account to see private metrics. The report covers a 28-day window ending three UTC dates ago and matches up to 200 top videos to channel history. It excludes missing topic groups. Minutes are estimated watch minutes, not YouTube Partner Program qualifying hours. The percentage column is a view-weighted average of reported video percentages. Subscribers are gross gains, not net change. Subscriber gains divided by views times 1,000 are a descriptive rate.

The automatic topic prompt can favor a group only when two groups in the same format have at least three videos and 300 views each, the leader has at least two subscriber gains and the rates differ. These are trial settings. The existing topic mix and available candidates still constrain selection. The model sees the group name only. If access fails, normal selection continues. DISABLE_GROWTH=1 skips the optional private query.

Compare the next four weeks with the preceding four for each channel separately. Use subscribers per 1,000 views and average percentage viewed for Shorts. For long videos check minutes watched and the opening retention curve in Studio. Review the Earn tab for actual eligibility. Do not scale near-identical templates or repeat a high-view title. Check narration, evidence and asset permissions before scaling a format.

[YouTube monetization policy](https://support.google.com/youtube/answer/1311392) · [Partner Program eligibility](https://support.google.com/youtube/answer/72851) · [Analytics channel reports](https://developers.google.com/youtube/analytics/channel_reports)
