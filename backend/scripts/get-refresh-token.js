// One-time local helper: run this once PER CHANNEL to mint a YouTube
// OAuth refresh token, using the channel's own Google/YouTube login.
// Usage: node scripts/get-refresh-token.js
//
// Prereqs: a Google Cloud project with the YouTube Data API v3 enabled,
// and an OAuth 2.0 Client ID of type "Desktop app". Put its client id/
// secret in .env as YT_CLIENT_ID / YT_CLIENT_SECRET (see README for the
// full walkthrough).
import 'dotenv/config';
import { google } from 'googleapis';
import http from 'http';
import open from 'open';
import { REQUIRED_SCOPES, OPTIONAL_SCOPES, missingScopes } from '../src/lib/youtube.js';

const REDIRECT_URI = 'http://localhost:8765/oauth2callback';

async function main() {
  const oauth2 = new google.auth.OAuth2(
    process.env.YT_CLIENT_ID,
    process.env.YT_CLIENT_SECRET,
    REDIRECT_URI
  );

  const authUrl = oauth2.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // forces a refresh_token every time
    // youtube.force-ssl is required by commentThreads.insert (first comment).
    // yt-analytics.readonly is required for subscribers gained, average view
    // percentage, and traffic source. Both are requested together so one
    // re-consent covers comments and analytics. Old tokens keep working for
    // upload until you replace them; analytics is skipped until you do.
    scope: [...Object.keys(REQUIRED_SCOPES), ...Object.keys(OPTIONAL_SCOPES)]
  });

  console.log('\nOpen this URL and sign in with the Google account that owns the channel');
  console.log('you want a token for (a browser tab will also open automatically):\n');
  console.log(authUrl + '\n');
  open(authUrl);

  const code = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, REDIRECT_URI);
      const code = url.searchParams.get('code');
      if (code) {
        res.end('Success! You can close this tab and return to the terminal.');
        server.close();
        resolve(code);
      }
    });
    server.listen(8765);
  });

  const { tokens } = await oauth2.getToken(code);

  // Google's consent screen lets each permission be unticked, and a token
  // without youtube.force-ssl silently breaks the first comment on every
  // run. Refuse to hand out a token that lacks a required scope.
  const missing = missingScopes(tokens.scope);
  if (missing.length) {
    console.error('\nThis token is missing permissions the pipeline needs, so it was NOT printed:');
    for (const scope of missing) console.error(`  - ${scope} (${REQUIRED_SCOPES[scope]})`);
    console.error('\nRun this again and leave every permission box ticked on Google\'s consent screen.');
    process.exit(1);
  }
  for (const scope of missingScopes(tokens.scope, Object.keys(OPTIONAL_SCOPES))) {
    console.warn(`\nNote: ${scope} was not granted, so ${OPTIONAL_SCOPES[scope]} will be skipped.`);
  }
  console.log('\nSave this as a GitHub repo secret for this channel (e.g. YT_REFRESH_TOKEN_CHANNEL1):\n');
  console.log(tokens.refresh_token);
  console.log('\n(YT_CLIENT_ID and YT_CLIENT_SECRET are shared across all channels - store those as secrets too.)');
}

main();
