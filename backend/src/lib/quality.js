// Pre-upload checks. A run that is mostly title cards, silent, or the wrong
// length must fail here so YouTube never receives it.

export function assessGate({ scenes = [], audioSeconds = 0, videoSeconds = 0, maxVolumeDb = null } = {}) {
  const total = scenes.length;
  const real = scenes.filter((scene) => scene?.imagery === 'real' && scene?.relevant === true).length;
  const cards = total - real;
  const ratio = total ? real / total : 0;
  const reasons = [];
  if (!total || ratio < 0.8) {
    reasons.push(`real imagery ${real}/${total} (${Math.round(ratio * 100)}%) is under 80%`);
  }
  if (maxVolumeDb == null || maxVolumeDb < -50) {
    reasons.push(`audio is silent (max ${maxVolumeDb == null ? 'unknown' : Number(maxVolumeDb).toFixed(1)} dB)`);
  }
  if (!(audioSeconds > 0) || !(videoSeconds > 0)) {
    reasons.push('duration is missing');
  } else {
    const diff = Math.abs(audioSeconds - videoSeconds);
    const limit = Math.max(2.5, audioSeconds * 0.12);
    if (diff > limit) {
      reasons.push(`duration is off by ${diff.toFixed(1)}s (audio ${audioSeconds.toFixed(1)}s, video ${videoSeconds.toFixed(1)}s)`);
    }
  }
  return { ok: reasons.length === 0, reasons, real, cards, total, ratio };
}

export function sceneRows(sceneLog = []) {
  const header = '| Scene | Shot | Source | Query | Score | Reason | Imagery |';
  const rule = '| --- | --- | --- | --- | --- | --- | --- |';
  const rows = sceneLog.map((row) => {
    const cell = (value) => String(value ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
    const score = Number.isFinite(Number(row.score)) ? Number(row.score).toFixed(2) : '';
    return `| ${row.scene} | ${row.shot} | ${cell(row.provider)} | ${cell(row.query)} | ${score} | ${cell(row.reason)} | ${row.real ? 'real' : 'card'} |`;
  });
  return [header, rule, ...rows].join('\n');
}
