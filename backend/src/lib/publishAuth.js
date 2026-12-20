import { google } from 'googleapis';
import { getYoutubeAuth, missingScopes } from './youtube.js';

export const targets = Object.freeze({
  channel1: 'BeyondOrdinaryPK',
  channel2: 'GoodnightTomorrowStories',
  channel3: 'HistoryUncovered-pk'
});

export async function checkPublisher(channel, providedAuth, providedApi) {
  const handle = Object.hasOwn(targets, channel.id) && targets[channel.id];
  if (!handle) throw new Error('Unknown YouTube destination');
  const label = channel.id + ' (@' + handle + ')';
  const repair = 'Run npm run get-token -- ' + channel.id + ' locally for ' + channel.refreshTokenEnv;
  if (!providedAuth) {
    for (const key of ['YT_CLIENT_ID', 'YT_CLIENT_SECRET', channel.refreshTokenEnv]) {
      if (!process.env[key]?.trim()) throw new Error(label + ': missing ' + key);
    }
  }
  const auth = providedAuth || getYoutubeAuth(channel);
  const api = providedApi || google.youtube({ version: 'v3', auth });
  let scopes, mine, target;
  try {
    const { token } = await auth.getAccessToken();
    if (!token) throw new Error();
    scopes = (await auth.getTokenInfo(token)).scopes;
    if (!missingScopes(scopes).length) {
      const list = async filter => (await api.channels.list({
        part: ['id'], maxResults: 50, ...filter
      }, { timeout: 20000 })).data;
      mine = await list({ mine: true });
      target = await list({ forHandle: handle });
    }
  } catch (err) {
    const code = err.response?.data?.error;
    if (code === 'invalid_grant' || err.message === 'invalid_grant') {
      throw new Error(label + ': invalid_grant. Verify the shared OAuth client. ' + repair);
    }
    if (code === 'invalid_client') throw new Error(label + ': check YT_CLIENT_ID and YT_CLIENT_SECRET');
    const status = Number(err.response?.status) || 'unavailable';
    throw new Error(label + ': YouTube authorization check failed (HTTP ' + status + '). Check API access, quota and connectivity.');
  }
  const missing = missingScopes(scopes);
  if (missing.length) throw new Error(label + ': missing ' + missing.join(', ') + '. ' + repair);
  const id = mine?.items?.[0]?.id;
  if (!id || mine.nextPageToken || mine.items.length !== 1 || target?.items?.length !== 1 ||
      target.nextPageToken || target.items[0].id !== id) {
    throw new Error(label + ': destination mismatch or unavailable. ' + repair);
  }
  return id;
}
