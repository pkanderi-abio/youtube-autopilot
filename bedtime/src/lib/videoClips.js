// Fits a stock video clip to its scene's narration length.
const MAX_STRETCH = 1.6;

// Slow the clip up to 1.6×, then loop it, so the picture lasts exactly as
// long as the narration. Stretch 1 and one copy means "trim to the scene".
export function fitClip(clipSeconds, sceneSeconds) {
  const clip = Math.max(0.1, Number(clipSeconds) || 0.1);
  const scene = Math.max(0.1, Number(sceneSeconds) || 0.1);
  const stretch = Math.min(MAX_STRETCH, Math.max(1, scene / clip));
  const copies = Math.max(1, Math.ceil(scene / (clip * stretch) - 1e-6));
  return { stretch, copies };
}
