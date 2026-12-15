import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fitClip } from '../src/lib/videoClips.js';

describe('stock clip fitting', () => {
  it('fits a clip to the voice by trimming, slowing, or looping', () => {
    assert.deepEqual(fitClip(12, 9), { stretch: 1, copies: 1 });
    const slowed = fitClip(8, 11);
    assert.ok(Math.abs(slowed.stretch - 1.375) < 1e-9);
    assert.equal(slowed.copies, 1);
    assert.deepEqual(fitClip(8, 20), { stretch: 1.6, copies: 2 });
  });
});
