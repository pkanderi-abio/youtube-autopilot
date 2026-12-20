import test from 'node:test';
import assert from 'node:assert/strict';
import { readStory,pilot,reviewStory,writeStory,storySeo } from '../src/lib/bedtime.js';
import { storySubtitles } from '../src/lib/storyPreview.js';
import { planEdit } from '../src/lib/editPlan.js';
import { loadChannel } from '../src/run-pipeline.js';
import { factCheckPackage } from '../src/steps/fact-check.js';

test('bedtime keeps story order, leaves a final pause and rejects a failed review',async()=>{
  const channel=await loadChannel('bedtime','short');
  const script=readStory(pilot,false);
  const plan=await planEdit(channel,script);
  assert.equal(plan.energy,'calm');
  assert.deepEqual(plan.scenes.map(s=>s.index),script.scenes.map((_,i)=>i));
  assert.equal(plan.scenes.at(-1).pauseSeconds,2);
  const seo=storySeo(channel,script);
  assert.match(seo.title,/Bedtime Story/);
  assert.ok(!seo.commentCta);
  await assert.rejects(factCheckPackage(channel,script,seo,{complete:async()=>({ok:false})}),/review failed/);
  assert.ok((await reviewStory(script,seo,async()=>({ok:true}))).ok);
  script.scenes.forEach(s=>s.speechDuration=2);
  assert.match(storySubtitles(script,plan),/00:00:02,650/);
});
test('validator retries an invalid draft and blocks repeated scenes or promotional language',async()=>{
  let tries=0;
  const s=await writeStory({format:'short'},{topic:pilot.title},async()=>++tries===1?{}:pilot);
  assert.equal(tries,2);
  assert.equal(s.scenes.length,pilot.scenes.length);
  assert.throws(()=>readStory({...pilot,scenes:[...pilot.scenes,pilot.scenes[0]]},false),/repeated/);
  assert.throws(()=>readStory({...pilot,summary:'Subscribe now'},false),/promotion/);
  assert.throws(()=>readStory(pilot,true),/storyboard/);
});
test('only the designated channel can receive a live upload',async()=>{
  const {verifyDestination}=await import('../src/lib/youtube.js');
  const api={channels:{list:async()=>({data:{items:[{id:'new'}]}})}};
  await assert.rejects(verifyDestination({},'',api),/Set BEDTIME_CHANNEL_ID/);
  await assert.rejects(verifyDestination({},'old',api),/does not match/);
  await verifyDestination({},'new',api);
});
