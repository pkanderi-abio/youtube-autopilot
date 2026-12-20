// Local setup. Keep Google tokens out of terminal output and Git history.
import 'dotenv/config';
import { google } from 'googleapis';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import open from 'open';
import { verifyDestination } from '../src/lib/youtube.js';

const channelId = 'UChwBSuPx-Bw-1oTJz5pT4VA';
const redirect = 'http://127.0.0.1:8765/oauth2callback';
const scopes = ['youtube.upload','youtube.readonly'].map(s=>'https://www.googleapis.com/auth/'+s);
async function setup() {
  const { YT_CLIENT_ID, YT_CLIENT_SECRET } = process.env;
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET) throw Error('Provide the existing desktop client in bedtime/.env');
  const auth = new google.auth.OAuth2(YT_CLIENT_ID, YT_CLIENT_SECRET, redirect);
  const state = randomUUID();
  const {codeVerifier, codeChallenge} = await auth.generateCodeVerifierAsync();
  const url = auth.generateAuthUrl({access_type:'offline',prompt:'consent',scope:scopes,
    state,code_challenge:codeChallenge,code_challenge_method:'S256'});
  const code = await new Promise((resolve,reject)=>{
    const server = http.createServer((req,res)=>{
      const u = new URL(req.url,redirect);
      if (u.pathname !== '/oauth2callback' || u.searchParams.get('state') !== state)
        return res.writeHead(400).end('Wrong callback');
      const value = u.searchParams.get('code');
      res.end('Return to the terminal for channel verification.');
      server.close();
      clearTimeout(timer);
      if (value) resolve(value); else reject(Error('Consent cancelled'));
    });
    const timer = setTimeout(()=>{ server.close();reject(Error('Consent expired')); },300000);
    timer.unref();
    server.on('error',reject);
    server.listen(8765,'127.0.0.1',()=>open(url).catch(e=>{server.close(); reject(e);}));
  });
  const {tokens} = await auth.getToken({code,codeVerifier});
  if (!tokens.refresh_token || !scopes.every(s=>tokens.scope?.split(' ').includes(s))) throw Error('Incomplete authorization');
  auth.setCredentials(tokens);
  await verifyDestination({},channelId,google.youtube({version:'v3',auth}));
  await new Promise((resolve,reject)=>{
    const proc = spawn('gh',['secret','set','YT_REFRESH_TOKEN_BEDTIME','--repo','pkanderi-abio/youtube-autopilot'],{stdio:['pipe','inherit','inherit']});
    proc.on('error',reject);
    proc.stdin.on('error',reject);
    proc.on('close',n=>n===0?resolve():reject(Error('GitHub secret setup failed')));
    proc.stdin.end(tokens.refresh_token);
  });
  console.log('Verified Goodnight Tomorrow and saved its upload credential to GitHub.');
}
setup().catch(()=>{console.error('Setup stopped. Check the desktop client, channel choice, Google consent and GitHub CLI access.');process.exitCode=1;});
