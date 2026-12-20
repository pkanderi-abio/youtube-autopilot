import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPublisher, targets } from '../src/lib/publishAuth.js';
import { REQUIRED_SCOPES } from '../src/lib/youtube.js';

const channel = { id: 'channel2', refreshTokenEnv: 'YT_REFRESH_TOKEN_CHANNEL2' };
const auth = {
  getAccessToken: async () => ({ token: 'fixture' }),
  getTokenInfo: async () => ({ scopes: Object.keys(REQUIRED_SCOPES) })
};
const api = { channels: { list: async ({ mine, forHandle }) => ({
  data: { items: [{ id: mine || forHandle === 'GoodnightTomorrowStories' ? 'A' : 'B' }] }
}) } };

test('correct destination and scopes pass', async () => {
  assert.equal(await checkPublisher(channel, auth, api), 'A');
  assert.equal(targets.channel1, 'BeyondOrdinaryPK');
  assert.equal(targets.channel3, 'HistoryUncovered-pk');
});
test('rejects another channel and ambiguous ownership', async () => {
  await assert.rejects(checkPublisher({...channel, id:'channel1'}, auth, api), /mismatch/);
  const multiple = { channels: { list: async () => ({ data: { items: [{id:'A'}, {id:'B'}] } }) } };
  await assert.rejects(checkPublisher(channel, auth, multiple), /mismatch/);
});
test('rejects read-only authorization', async () => {
  await assert.rejects(checkPublisher(channel, {...auth, getTokenInfo: async () => ({scopes:[]})}, api), /youtube.upload/);
});
test('provider details stay private on authentication errors', async () => {
  for (const error of ['invalid_grant', 'invalid_client', 'unknown']) {
    const fail = async () => { throw Object.assign(new Error('private'), {response:{data:{error}}}); };
    await assert.rejects(checkPublisher(channel, {...auth, getAccessToken: fail}, api), e =>
      !e.message.includes('private') && e.message.includes('channel2') &&
      (error !== 'invalid_grant' || e.message.includes(channel.refreshTokenEnv)));
  }
});
