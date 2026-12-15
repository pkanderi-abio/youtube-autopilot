import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseShortVariant,
  eligiblePool,
  inSeason,
  normalizeStatCount,
  partNumber,
  pickPillar,
  retirementList,
  usesInWindow,
  viewsAt7Days
} from '../src/lib/poolPolicy.js';
import { buildPerformanceHint } from '../src/lib/analytics.js';
import { fixAllCapsTitle, pickTitle, scoreTitle, titleLooksVague, titleTooSimilar } from '../src/lib/titles.js';
import { applyFactFix } from '../src/steps/fact-check.js';

const now = new Date('2026-12-11T00:00:00Z');

function video(partial) {
  return { format: 'short', publishedAt: '2026-12-01T00:00:00Z', ...partial };
}

describe('pool policy', () => {
  const channel = {
    pillars: [
      { id: 'howItWorks', label: 'How it works', share: 0.6 },
      { id: 'tinyPlaces', label: 'Tiny places', share: 0.4 }
    ],
    topicPool: [
      { topic: 'Windows', pillar: 'howItWorks' },
      { topic: 'Monaco', pillar: 'tinyPlaces' },
      { topic: 'Jingle', pillar: 'tinyPlaces', season: 'december' }
    ]
  };

  it('caps a pool item at two uses in 75 days and allows it again later', () => {
    const history = { videos: [
      video({ sourcePoolItem: 'Windows', publishedAt: '2026-12-01T00:00:00Z' }),
      video({ sourcePoolItem: 'Windows', publishedAt: '2026-11-01T00:00:00Z' }),
      video({ sourcePoolItem: 'Windows', publishedAt: '2026-08-01T00:00:00Z' })
    ] };
    assert.equal(usesInWindow(history.videos, 'Windows', now), 2);
    assert.deepEqual(eligiblePool(channel, history, { now }).map((item) => item.topic), ['Monaco', 'Jingle']);
    assert.equal(partNumber(history.videos, 'Windows'), 4);
  });

  it('keeps Jingle Bells out of the pool except in December', () => {
    assert.equal(inSeason({ season: 'december' }, new Date('2026-07-01T00:00:00Z')), false);
    assert.equal(inSeason({ season: 'december' }, new Date('2026-12-20T00:00:00Z')), true);
    const july = eligiblePool(channel, { videos: [] }, { now: new Date('2026-07-01T00:00:00Z') });
    assert.ok(!july.some((item) => item.topic === 'Jingle'));
  });

  it('picks the pillar that is under its share', () => {
    const history = { videos: [
      video({ sourcePoolItem: 'Windows' }),
      video({ sourcePoolItem: 'Windows' }),
      video({ sourcePoolItem: 'Windows' })
    ] };
    const pool = channel.topicPool;
    assert.equal(pickPillar(channel, history, pool).id, 'tinyPlaces');
  });

  it('retires a weak item only after three aged uses', () => {
    const rows = [10, 20, 12].map((views, i) => ({
      sourcePoolItem: 'Weak',
      publishedAt: '2026-10-01T00:00:00Z',
      viewsAt7d: views,
      viewCount: views
    }));
    rows.push({ sourcePoolItem: 'New', publishedAt: '2026-12-10T00:00:00Z', viewCount: 0, viewsAt7d: null });
    const retired = retirementList(rows, now);
    assert.equal(retired.length, 1);
    assert.equal(retired[0].topic, 'Weak');
    assert.equal(retired[0].median, 12);
  });

  it('records a missing stat as null and treats the September zero window as unknown', () => {
    assert.equal(normalizeStatCount('2026-09-15T00:00:00Z', 0), null);
    assert.equal(normalizeStatCount('2026-11-15T00:00:00Z', 0), 0);
    assert.equal(normalizeStatCount('2026-11-15T00:00:00Z', 12, { present: false }), null);
    assert.equal(viewsAt7Days({ publishedAt: '2026-09-15T00:00:00Z', viewCount: 0 }, now), null);
    assert.equal(viewsAt7Days({ publishedAt: '2026-11-01T00:00:00Z', viewCount: 40, viewsAt7d: 18 }, now), 18);
  });

  it('alternates the short length', () => {
    const facts = { format: 'short', contentStyle: '' };
    assert.equal(chooseShortVariant(facts, { videos: [] }).id, 'standard');
    assert.equal(chooseShortVariant(facts, { videos: [video({})] }).id, 'brief');
    assert.equal(chooseShortVariant(facts, { videos: [] }, { SHORT_TARGET_SECONDS: '30' }).id, 'override');
  });

  it('builds a 60-day hint with top and bottom items and a stop list', () => {
    const videos = [];
    for (let i = 0; i < 4; i++) {
      videos.push({
        title: i % 2 ? 'A Short Title' : 'A Much Longer Title About Airplanes And Doors',
        publishedAt: '2026-11-20T00:00:00Z',
        sourcePoolItem: i < 2 ? 'Windows' : 'Monaco',
        viewsAt7d: i < 2 ? 140 : 20,
        viewCount: 999
      });
    }
    const hint = buildPerformanceHint({
      videos,
      pool: [{ topic: 'Windows', pillar: 'howItWorks' }, { topic: 'Monaco', pillar: 'tinyPlaces' }],
      now
    });
    assert.match(hint, /last 60 days/);
    assert.match(hint, /Windows/);
    assert.match(hint, /Stop doing/);
    assert.match(hint, /over 30 characters/);
  });
});

describe('titles and fact fixes', () => {
  it('prefers a long title with a number over a short one, and caps Count', () => {
    const weak = scoreTitle('Count Sheep', { baby: true, countShare: 0.5 });
    const strong = scoreTitle('Which Sheep Is Missing From the Dream!', { baby: true, countShare: 0.5 });
    assert.ok(strong.score > weak.score);
    const choice = pickTitle(['Count the Ducks', 'Five Little Ducks Swimming Away!'], { baby: true, countShare: 0.5 });
    assert.match(choice.winner.title, /Five Little Ducks/);
  });

  it('skips vague or recent-duplicate candidates when picking a title', () => {
    const choice = pickTitle([
      'The Secret Power of Destiny',
      'Why Roman Concrete Repairs Cracks After 2,000 Years',
      'How Roman Concrete Lasts 2,000 Years Under Water'
    ], {
      recentTitles: ['How Roman Concrete Lasts 2,000 Years in Sea Water']
    });
    assert.equal(choice.winner.title, 'Why Roman Concrete Repairs Cracks After 2,000 Years');
    assert.equal(titleLooksVague('The Beauty of Influence'), true);
    assert.equal(titleTooSimilar('Roman Concrete Lasts 2000 Years', ['Roman Concrete Lasts 2000 Years Underwater']), true);
    assert.equal(fixAllCapsTitle('ROMAN CONCRETE LASTS 2000 YEARS'), 'Roman Concrete Lasts 2000 Years');
  });

  it('applies a fact-check correction without calling a model', () => {
    const script = { scenes: [{ narration: 'Fiji has the loudest sound.', visual: 'a beach' }], narration: 'old' };
    const seo = { title: 'Fiji Was Loud', description: 'Fiji.' };
    const fixed = applyFactFix(script, seo, {
      title: 'Krakatoa Was Heard 3,000 Miles Away',
      description: 'The 1883 eruption.',
      scenes: [{ narration: 'Krakatoa was heard thousands of miles away.', visual: 'a volcano' }]
    });
    assert.match(fixed.seo.title, /Krakatoa/);
    assert.match(fixed.script.narration, /Krakatoa/);
    assert.match(fixed.script.scenes[0].visual, /volcano/);
  });

  it('applies only the changed scenes by index on a long script', () => {
    const script = { scenes: ['a', 'b', 'Dr. Elena Marquez proved it.', 'd'].map((narration) => ({ narration, visual: 'v' })) };
    const seo = { title: 'Roman Concrete', description: 'd' };
    const fixed = applyFactFix(script, seo, { scenes: [{ index: 2, narration: 'Researchers proposed it.' }] });
    assert.deepEqual(fixed.script.scenes.map((s) => s.narration), ['a', 'b', 'Researchers proposed it.', 'd']);
    assert.equal(fixed.seo.title, 'Roman Concrete');
  });
});
