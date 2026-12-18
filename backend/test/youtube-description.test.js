import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendVisualAttribution } from '../src/run-pipeline.js';
import {
  descriptionBytes,
  fitYoutubeDescription,
  youtubeUploadDescription,
  YOUTUBE_DESCRIPTION_MAX_BYTES,
  VISUAL_CREDIT_HEADER,
  VISUAL_SOURCES_PREFIX
} from '../src/lib/youtubeDescription.js';

function withSilentLog(fn) {
  const original = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = original;
  }
}

describe('YouTube description limit', () => {
  it('lists each repeated asset once so a long shot list stays uploadable', () => {
    const ids = ['104706600', '104706601', '104706602'];
    const sources = [];
    for (const id of ids) {
      for (let copy = 0; copy < 80; copy += 1) {
        sources.push({ provider: 'commons', kind: 'image', id, user: 'Archive' });
      }
    }
    const credited = {
      provider: 'commons',
      kind: 'image',
      id: '55',
      user: 'Ada',
      license: 'CC BY-SA 4.0',
      pageUrl: 'https://commons.wikimedia.org/wiki/File:Wheel.jpg'
    };
    sources.push(credited, { ...credited }, { provider: 'card', id: '0-1', kind: 'image' });
    sources.push({ provider: 'pexels', kind: 'video', id: '99', user: 'A<da>', license: 'Pexels' });

    const naive = sources
      .filter((item) => item.provider !== 'card')
      .map((item) => `${item.provider} ${item.kind} ${item.id} (${item.user})`)
      .join(', ');
    assert.ok(naive.length > YOUTUBE_DESCRIPTION_MAX_BYTES);

    const seo = {
      description: 'Temperatures < 0 froze the cistern. Ships waited.',
      hashtags: ['#history', '#documentary']
    };
    const script = {};
    withSilentLog(() => appendVisualAttribution({ sources }, seo, script));

    assert.equal(script.sources, sources);
    assert.equal(/[<>]/.test(seo.description), false);
    assert.ok(seo.description.startsWith('Temperatures  0 froze the cistern. Ships waited.'));
    for (const id of ids) {
      assert.equal(seo.description.split(`commons image ${id} (Archive)`).length - 1, 1);
    }
    assert.equal(seo.description.split('commons image 55 (Ada)').length - 1, 1);
    assert.equal(
      seo.description.split('Ada, CC BY-SA 4.0, https://commons.wikimedia.org/wiki/File:Wheel.jpg').length - 1,
      1
    );
    assert.ok(seo.description.includes('pexels video 99 (Ada)'));
    assert.equal(seo.description.includes('card'), false);

    const uploaded = youtubeUploadDescription(seo.description, seo.hashtags);
    assert.ok(descriptionBytes(uploaded) <= YOUTUBE_DESCRIPTION_MAX_BYTES);
    assert.equal(/[<>]/.test(uploaded), false);
    assert.ok(uploaded.endsWith('#history #documentary'));
    assert.ok(uploaded.startsWith(seo.description));
  });

  it('trims the source catalogue on whole entries and keeps the description and CC BY credit', () => {
    const seoText = 'The harbour wall still stands.';
    const audio = 'Audio attribution (CC BY 4.0): https://example.com/narration';
    const credit = 'Ada Lovelace, CC BY-SA 4.0, https://commons.wikimedia.org/wiki/File:Harbour.jpg';
    const entries = Array.from({ length: 200 }, (_, index) => (
      `commons image ${String(index).padStart(4, '0')} (museum archive)`
    ));
    const raw = [
      seoText,
      audio,
      `${VISUAL_CREDIT_HEADER}\n${credit}`,
      `${VISUAL_SOURCES_PREFIX}${entries.join(', ')}`
    ].join('\n\n');
    assert.ok(descriptionBytes(raw) > YOUTUBE_DESCRIPTION_MAX_BYTES);

    const hashtags = ['#history', '#unearthed'];
    const fitted = fitYoutubeDescription(raw, hashtags);

    assert.ok(descriptionBytes(fitted.uploaded) <= YOUTUBE_DESCRIPTION_MAX_BYTES);
    assert.equal(/[<>]/.test(fitted.uploaded), false);
    assert.equal(fitted.baseTrimmed, false);
    assert.ok(fitted.uploaded.startsWith(seoText));
    assert.ok(fitted.description.includes(audio));
    assert.ok(fitted.description.includes(credit));
    assert.equal(fitted.droppedCredits, 0);
    assert.ok(fitted.droppedSources > 0);
    assert.ok(fitted.sources.length > 0);
    assert.deepEqual(fitted.sources, entries.slice(0, fitted.sources.length));
    assert.match(
      fitted.description,
      /Visual sources: commons image \d{4} \(museum archive\)(?:, commons image \d{4} \(museum archive\))*$/
    );
    assert.ok(fitted.uploaded.endsWith('#history #unearthed'));

    const again = fitYoutubeDescription(fitted.description, hashtags);
    assert.equal(again.uploaded, fitted.uploaded);
    assert.equal(again.description, fitted.description);
  });

  it('keeps a prefix of CC BY lines when those credits are what overflows', () => {
    const seoText = 'Roman concrete set under seawater.';
    const credits = Array.from({ length: 80 }, (_, index) => (
      `Author ${String(index).padStart(2, '0')}, CC BY 4.0, https://commons.wikimedia.org/wiki/File:Stone_${String(index).padStart(2, '0')}_${'x'.repeat(40)}.jpg`
    ));
    const raw = `${seoText}\n\n${VISUAL_CREDIT_HEADER}\n${credits.join('\n')}\n\n${VISUAL_SOURCES_PREFIX}commons image 1 (museum)`;
    assert.ok(descriptionBytes(raw) > YOUTUBE_DESCRIPTION_MAX_BYTES);

    const fitted = fitYoutubeDescription(raw, []);
    assert.ok(descriptionBytes(fitted.uploaded) <= YOUTUBE_DESCRIPTION_MAX_BYTES);
    assert.equal(fitted.baseTrimmed, false);
    assert.ok(fitted.description.startsWith(seoText));
    assert.ok(fitted.credits.length > 0);
    assert.ok(fitted.credits.length < credits.length);
    assert.deepEqual(fitted.credits, credits.slice(0, fitted.credits.length));
    const dropped = credits[fitted.credits.length];
    assert.equal(fitted.description.includes(dropped), false);
  });

  it('removes < and > from the description, credits, sources, and hashtags', () => {
    const raw = [
      'Compare 5 < 10 and keep <b>ships</b>.',
      `${VISUAL_CREDIT_HEADER}\nSam <Studio>, CC BY 4.0, https://example.com/a<b>.jpg`,
      `${VISUAL_SOURCES_PREFIX}commons image 7 (A<da>), pexels video 3`
    ].join('\n\n');
    const uploaded = youtubeUploadDescription(raw, ['#ice<age>', '#ok']);
    assert.equal(/[<>]/.test(uploaded), false);
    assert.ok(uploaded.includes('Compare 5  10 and keep bships/b.'));
    assert.ok(uploaded.includes('Sam Studio, CC BY 4.0, https://example.com/ab.jpg'));
    assert.ok(uploaded.includes('commons image 7 (Ada)'));
    assert.ok(uploaded.includes('pexels video 3'));
    assert.ok(uploaded.endsWith('#iceage #ok'));
    assert.equal(youtubeUploadDescription('Hello.', ['#shorts']), 'Hello.\n\n#shorts');
  });

  it('counts the limit in UTF-8 bytes so a 5000-character multibyte string still fits', () => {
    assert.equal(youtubeUploadDescription('a'.repeat(5000), []), 'a'.repeat(5000));

    const asciiOver = youtubeUploadDescription(`${'a'.repeat(5001)}`, []);
    assert.equal(asciiOver, 'a'.repeat(5000));
    assert.equal(descriptionBytes(asciiOver), 5000);

    const multibyte = 'é'.repeat(5000);
    assert.equal(multibyte.length, 5000);
    assert.equal(descriptionBytes(multibyte), 10000);
    const fitted = youtubeUploadDescription(multibyte, []);
    assert.equal(fitted, 'é'.repeat(2500));
    assert.equal(descriptionBytes(fitted), 5000);

    assert.equal(descriptionBytes('😀'), 4);
    const emojiFitted = youtubeUploadDescription('😀'.repeat(1251), []);
    assert.equal(emojiFitted, '😀'.repeat(1250));
    assert.equal(descriptionBytes(emojiFitted), 5000);
    assert.equal(emojiFitted.includes('\uFFFD'), false);
  });

  it('cuts an over-long description on a word boundary when nothing else can be dropped', () => {
    const sentence = 'The harbour wall still stands.';
    const raw = `${sentence} ${'word '.repeat(1100)}`;
    assert.ok(descriptionBytes(raw) > YOUTUBE_DESCRIPTION_MAX_BYTES);
    const fitted = fitYoutubeDescription(raw, ['#history']);
    assert.ok(descriptionBytes(fitted.uploaded) <= YOUTUBE_DESCRIPTION_MAX_BYTES);
    assert.equal(fitted.baseTrimmed, true);
    assert.ok(fitted.uploaded.startsWith(sentence));
    assert.ok(fitted.uploaded.includes('\n\n#history'));
    assert.match(fitted.description, /word$/);
  });
});
