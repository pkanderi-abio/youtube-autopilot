import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pickTrailerTarget, trailerTopic } from '../src/lib/funnel.js';
import { limitsFor, sectionFloor } from '../src/steps/2-script.js';

const now = new Date('2026-12-20T12:00:00Z');
const channel = { format: 'short', shortsTrailLong: true };
const long = (url, day, extra = {}) => ({ url, title: `Doc ${url}`, format: 'long', publishedAt: `2026-12-${day}T16:00:00Z`, ...extra });

describe('shorts funnel', () => {
  it('teases the newest long that has no teaser yet', () => {
    const history = { videos: [long('a', 15), long('b', 18, { sourcePoolItem: 'Pool B', pillar: 'p' })] };
    assert.equal(pickTrailerTarget(channel, history, now).url, 'b');
    const topic = trailerTopic(pickTrailerTarget(channel, history, now));
    assert.equal(topic.topic, 'Pool B');
    assert.equal(topic.trailerFor.url, 'b');
  });
  it('moves to the next long once one is teased, and stops after the window', () => {
    const history = { videos: [long('a', 15), long('b', 18), { format: 'short', trailerFor: 'b', publishedAt: '2026-12-19T19:00:00Z' }] };
    assert.equal(pickTrailerTarget(channel, history, now).url, 'a');
    assert.equal(pickTrailerTarget(channel, { videos: [long('old', '01')] }, now), null);
  });
  it('is off for channels without shortsTrailLong and for long runs', () => {
    const history = { videos: [long('a', 18)] };
    assert.equal(pickTrailerTarget({ format: 'short' }, history, now), null);
    assert.equal(pickTrailerTarget({ format: 'long', shortsTrailLong: true }, history, now), null);
  });
});

describe('long limits', () => {
  it('lets a channel stretch the long format', () => {
    assert.equal(limitsFor({}, 'long').sections, 6);
    const L = limitsFor({ longLimits: { sections: 9, minutes: 11, minWords: 1350 } }, 'long');
    assert.equal(L.sections, 9);
    assert.equal(L.minWords, 1350);
    assert.equal(L.sectionScenes, '5-7');
  });
});

describe('long script section floor', () => {
  const L = { minWords: 1350, sectionMin: 120 };
  it('asks each section for its share of the words still needed', () => {
    assert.equal(sectionFloor(L, 0, 9), 150);
    assert.equal(sectionFloor(L, 1000, 2), 175);
    assert.equal(sectionFloor(L, 1400, 1), 120);
  });
});
