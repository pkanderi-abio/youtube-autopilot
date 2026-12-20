# Goodnight Tomorrow

Isolated project for @GoodnightTomorrowStories. The workflow checks the authorized YouTube channel ID before generating a live upload. The three other channels keep their own workflows and history.

## Preview locally

Use Node 22, Python 3.12 and a Linux shell with curl and sha256sum. Run from this folder.

```sh
npm ci
python -m pip install kokoro-onnx==0.6.1 soundfile==0.14.0
bash scripts/voices.sh
npm test
npm run mock -- bedtime short
```

This renders the fixed test story with local Kokoro narration. The model and voice file come from the kokoro-onnx v1.0 release. See [Kokoro model card](https://huggingface.co/hexgrad/Kokoro-82M). For a new story use GEMINI_API_KEY in a local .env file and run npm run dry-run -- bedtime long. Inspect out/bedtime and check narration, artwork, factual claims and repetition.

## Enable publishing

1. Use a local checkout with GitHub CLI authenticated to the repository, a browser, and the existing desktop OAuth client with YouTube Data API enabled. Set YT_CLIENT_ID and YT_CLIENT_SECRET in bedtime/.env to match the GitHub Actions client. Keep this file private.
2. Run npm run get-token and select Goodnight Tomorrow. The local helper checks the channel ID, requests upload and read-only access, and stores YT_REFRESH_TOKEN_BEDTIME directly in GitHub via gh. It does not print the refresh token. Do not use an existing channel's token.
3. Run Bedtime stories manually on main with Publish unchecked for a preview. Keep the existing repository secrets GEMINI_API_KEY, YT_CLIENT_ID and YT_CLIENT_SECRET. Check the workflow artifact. A live job generates a new story and requests a public Made for Kids upload. It does not republish the pilot.
4. Set the repository Actions variable BEDTIME_AUTO_PUBLISH to true only after preview and authorization. Remove it to pause. Schedule is 13:00 UTC daily for Shorts and 14:00 UTC Wednesday, Saturday and Sunday for long stories. Check Studio before retrying any interrupted publication. Keep history writes enabled for Actions.
