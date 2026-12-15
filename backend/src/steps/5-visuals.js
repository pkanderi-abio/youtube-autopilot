// Step 5 - free visuals for each scene the edit plan kept: stock clips and
// photos for TeslaTravel and History, free illustrations for Storytime, then
// ffmpeg camera moves (freeVisuals.js). There is no paid image or video model.
import { generateFreeVisuals } from '../lib/freeVisuals.js';

export function frameSize(format) {
  return format === 'short' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
}

export function generateVisuals(channel, script, workDir, plan, options) {
  return generateFreeVisuals(channel, script, workDir, plan, options);
}
