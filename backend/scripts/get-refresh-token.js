// Local only. One Google consent per destination. No grant is printed or written to disk.
import 'dotenv/config';
import { google } from 'googleapis';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import open from 'open';
import { REQUIRED_SCOPES, OPTIONAL_SCOPES } from '../src/lib/youtube.js';
import { checkPublisher, targets } from '../src/lib/publishAuth.js';

const repo = 'github.com/pkanderi-abio/youtube-autopilot';
// Match the original localhost registration. Never redirect to an arbitrary host.
const callback = process.env.YT_REDIRECT_URI || 'http://localhost:8765/oauth2callback';
const allowed = new Map([
  ['http://localhost:8765/oauth2callback', '/oauth2callback'],
  ['http://127.0.0.1:8765/oauth2callback', '/oauth2callback'],
  ['http://localhost:8765/', '/'],
  ['http://127.0.0.1:8765/', '/']
]);

async function consent(auth) {
  const state = randomUUID();
  const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync();
  const url = auth.generateAuthUrl({
    access_type: 'offline', prompt: 'select_account consent', state,
    code_challenge_method: 'S256', code_challenge: codeChallenge,
    scope: [...Object.keys(REQUIRED_SCOPES), ...Object.keys(OPTIONAL_SCOPES)]
  });
  const server = http.createServer();
  let timer;
  try {
    server.listen(8765, '127.0.0.1');
    await once(server, 'listening');
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error()), 300000);
      server.on('request', (req, res) => {
        let u;
        try { u = new URL(req.url, callback); } catch { return res.writeHead(400).end(); }
        if (req.method !== 'GET' || u.origin !== new URL(callback).origin ||
            u.pathname !== allowed.get(callback) || u.searchParams.get('state') !== state) {
          return res.writeHead(400).end();
        }
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('Return to Terminal for the channel verification result.');
        const value = u.searchParams.get('code');
        if (value) resolve(value);
        else reject(new Error());
      });
      open(url).catch(reject);
    });
    return (await auth.getToken({ code, codeVerifier })).tokens;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

async function main() {
  if (!allowed.has(callback)) throw new Error('YT_REDIRECT_URI must be a supported loopback callback on port 8765.');
  const key = process.argv[2];
  if (!Object.hasOwn(targets, key) || process.env.CI || !process.stdin.isTTY) {
    throw new Error('Use a local terminal: npm run get-token -- channel1 (or channel2, channel3)');
  }
  const { channels } = JSON.parse(await readFile('config/channels.json', 'utf8'));
  const channel = channels.find(c => c.id === key);
  if (channel?.refreshTokenEnv !== 'YT_REFRESH_TOKEN_' + key.toUpperCase()) throw new Error('Check channel configuration.');
  const { YT_CLIENT_ID, YT_CLIENT_SECRET } = process.env;
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET) throw new Error('Configure the existing OAuth client in backend/.env.');
  if (spawnSync('gh', ['auth','status','--hostname','github.com'], { stdio: 'ignore' }).status !== 0) {
    throw new Error('Install GitHub CLI and run gh auth login for github.com first.');
  }
  console.log('In Google choose @' + targets[key] + '. Use the same OAuth client as Actions.');
  console.log('Redirect URI:', callback);
  console.log('For a Web client, register that exact URI under Authorized redirect URIs in Google Cloud.');
  const auth = new google.auth.OAuth2(YT_CLIENT_ID, YT_CLIENT_SECRET, callback);
  const tokens = await consent(auth).catch(() => {
    throw new Error('Consent failed. Check the OAuth client, local port 8765 and Google permissions.');
  });
  if (!tokens.refresh_token) throw new Error('No offline grant received. Nothing saved.');
  // Verify a real refresh, rather than trusting the initial access token.
  auth.setCredentials({ refresh_token: tokens.refresh_token });
  const id = await checkPublisher(channel, auth);
  const cli = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await cli.question('Verified @' + targets[key] + ' (' + id + '). Replace ' +
      channel.refreshTokenEnv + ' in ' + repo + '? Type yes to save: ');
    if (answer.trim() !== 'yes') return console.log('Repository unchanged.');
  } finally { cli.close(); }
  const result = spawnSync('gh', ['secret','set',channel.refreshTokenEnv,'--repo',repo], {
    input: auth.credentials.refresh_token, stdio: ['pipe','ignore','ignore'], timeout: 60000
  });
  if (result.status !== 0) throw new Error('GitHub secret update not confirmed. Check repository access and secret timestamp.');
  console.log('Updated', channel.refreshTokenEnv, 'for @' + targets[key]);
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
