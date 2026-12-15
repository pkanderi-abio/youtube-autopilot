import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { coverScale, edgeFade } from '../src/steps/6-render.js';

describe('render filter builders', () => {
  describe('coverScale', () => {
    it('scales up, crops to target, and normalises SAR', () => {
      assert.equal(
        coverScale(1920, 1080),
        'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1'
      );
    });
  });

  describe('edgeFade', () => {
    it('returns an empty filter for cut', () => {
      assert.equal(edgeFade('cut', 0.4, 4), '');
    });

    it('returns an empty filter when transitionSeconds is missing', () => {
      assert.equal(edgeFade('fade', undefined, 4), '');
    });

    it('returns an empty filter when the fade would be shorter than 0.05s', () => {
      assert.equal(edgeFade('fade', 0.04, 4), '');
    });

    it('returns an empty filter when duration/4 caps the fade below 0.05s', () => {
      assert.equal(edgeFade('fade', 0.4, 0.16), '');
    });

    it('builds fade in/out without colour for a fade transition', () => {
      assert.equal(
        edgeFade('fade', 0.4, 4),
        ',fade=t=in:st=0:d=0.400,fade=t=out:st=3.600:d=0.400'
      );
    });

    it('builds dip transitions with a black colour', () => {
      assert.equal(
        edgeFade('dip', 0.5, 4),
        ',fade=t=in:st=0:d=0.500:color=black,fade=t=out:st=3.500:d=0.500:color=black'
      );
    });

    it('clamps the fade to a quarter of the duration', () => {
      assert.equal(
        edgeFade('fade', 2, 4),
        ',fade=t=in:st=0:d=1.000,fade=t=out:st=3.000:d=1.000'
      );
    });

    it('never starts the fade-out before zero', () => {
      assert.equal(
        edgeFade('fade', 0.4, 0.2),
        ',fade=t=in:st=0:d=0.050,fade=t=out:st=0.150:d=0.050'
      );
    });
  });
});
