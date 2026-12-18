// Builds an authenticated googleapis client for a channel, using a
// long-lived refresh token (see scripts/get-refresh-token.js).
import { google } from 'googleapis';

export function getYoutubeAuth(channel) {
  const refreshToken = process.env[channel.refreshTokenEnv];
  if (!refreshToken) {
    throw new Error(`Missing env var ${channel.refreshTokenEnv} for channel ${channel.id}`);
  }
  const oauth2 = new google.auth.OAuth2(
    process.env.YT_CLIENT_ID,
    process.env.YT_CLIENT_SECRET,
    'http://localhost:8765/oauth2callback'
  );
  oauth2.setCredentials({ refresh_token: refreshToken });
  return oauth2;
}

export function getYoutubeClient(channel) {
  return google.youtube({ version: 'v3', auth: getYoutubeAuth(channel) });
}

export function getYoutubeAnalytics(channel) {
  return google.youtubeAnalytics({ version: 'v2', auth: getYoutubeAuth(channel) });
}

// Scopes the pipeline needs from a channel's refresh token. Google's
// consent screen lets each one be unticked, so a freshly minted token can
// still lack one: commentThreads.insert then fails with "Insufficient
// Permission" on every run (Nov-Dec 2026). Check before trusting a token.
export const REQUIRED_SCOPES = {
  'https://www.googleapis.com/auth/youtube.upload': 'upload videos',
  'https://www.googleapis.com/auth/youtube': 'thumbnails, playlists, analytics view counts',
  'https://www.googleapis.com/auth/youtube.force-ssl': 'post the first comment'
};
export const OPTIONAL_SCOPES = {
  'https://www.googleapis.com/auth/yt-analytics.readonly': 'audience analytics'
};
export const COMMENT_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';

// granted: a space-separated scope string (as Google returns it) or array.
export function missingScopes(granted, wanted = Object.keys(REQUIRED_SCOPES)) {
  const have = new Set(Array.isArray(granted) ? granted : String(granted || '').split(/\s+/).filter(Boolean));
  return wanted.filter((scope) => !have.has(scope));
}

// Asks Google which scopes the channel's token actually carries. Returns
// an array of scope URLs, or null if Google couldn't be asked (callers
// then fall back to just trying the call).
export async function grantedScopes(auth) {
  try {
    const { token } = await auth.getAccessToken();
    if (!token) return null;
    const info = await auth.getTokenInfo(token);
    return info.scopes || [];
  } catch {
    return null;
  }
}
