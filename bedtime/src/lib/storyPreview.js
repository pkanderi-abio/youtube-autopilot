import { copyFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pilot, readStory, storySeo } from './bedtime.js';
import { planEdit } from './editPlan.js';
import { probeDuration } from './ffmpeg.js';
import { generateVoice } from '../steps/4-voice.js';
import { generateVisuals } from '../steps/5-visuals.js';
import { renderVideo } from '../steps/6-render.js';
import { generateThumbnail } from '../steps/7-thumbnail.js';

const stamp = seconds => new Date(Math.round(seconds * 1000)).toISOString().slice(11,23).replace('.',',');

export function storySubtitles(script,plan) {
  let t = 0;
  return plan.scenes.map(({index,pauseSeconds},i)=>{
    const scene = script.scenes[index];
    const start = t;
    t += scene.speechDuration + pauseSeconds;
    return `${i+1}\n${stamp(start)} --> ${stamp(t)}\n${scene.narration}\n`;
  }).join('\n');
}

// The illustrated episode is a fixed author-written story. Scheduled runs use writeStory.
export async function renderPilot(channel,work,localDir) {
  const script = readStory(pilot,false);
  const seo = {...storySeo(channel,script), pillar:'cozyHome'};
  const plan = await planEdit(channel,script);
  if(localDir) {
    for(const [i,s] of script.scenes.entries()) {
      s.audioPath = path.join(localDir,'channel2-'+i+'.wav');
      s.speechDuration = await probeDuration(s.audioPath);
    }
  } else await generateVoice(channel,script,work);
  await generateVisuals(channel,script,work,plan);
  const video = await renderVideo(channel,script,{},work,plan);
  const thumbs = await generateThumbnail(channel,script,seo,work);
  const base = path.join(work,channel.id);
  await copyFile(video,base+'.mp4');
  await copyFile(thumbs.variantB,base+'.jpg');
  await copyFile(thumbs.primary,base+'-B.jpg');
  await writeFile(base+'.srt',storySubtitles(script,plan));
  return {script,plan,seo};
}
