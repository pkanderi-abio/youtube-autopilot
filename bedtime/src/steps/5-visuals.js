// Step 5 - visuals for each scene the edit plan kept. Free stock clips and
// photos for TeslaTravel and History (freeVisuals.js). Channels with
// "visualStyle": "cartoon" draw every scene from its spec with our own
// cartoon cast (cartoon.js). There is no paid image or video model.
import { generateFreeVisuals } from '../lib/freeVisuals.js';
import { generateCartoonVisuals } from '../lib/cartoon.js';

export function frameSize(format) {
  return format === 'short' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
}

export function generateVisuals(channel, script, workDir, plan, options) {
  if (channel.visualStyle === 'cartoon') return generateCartoonVisuals(channel, script, workDir, plan);
  return generateFreeVisuals(channel, script, workDir, plan, options);
}
