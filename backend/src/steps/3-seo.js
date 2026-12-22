// Step 3 - dedicated SEO/metadata pass: title, description, tags,
// hashtags, and a first-comment hook. Deliberately split out from script
// generation (step 2) rather than requested in the same call - mirrors
// how a real content team separates "write the script" from "optimize
// for search/CTR", and grounding the title/description in the FINISHED
// narration (instead of guessing before the script exists, which is what
// the single-call approach used to do) produces metadata that actually
// matches what the video says.
import { completeJSON } from '../lib/llm.js';
import { storySeo } from '../lib/bedtime.js';
import { fixAllCapsTitle, pickTitle, titleLooksVague, titleTooSimilar } from '../lib/titles.js';
import { countTitleShare } from '../lib/poolPolicy.js';

const RECENT_TITLES_WINDOW = 15;
const MAX_TITLE_FIX_ATTEMPTS = 2;

// A series tag such as " | Kids Songs #shorts" goes on after the title is
// picked, and comes off recent titles before they are compared: every title
// sharing it would otherwise read as a near-duplicate.
export function titleSuffixFor(channel) {
  return channel.format === 'short' ? String(channel.shortTitleSuffix || '') : String(channel.longTitleSuffix || '');
}

export function stripSuffix(title, suffix) {
  const text = String(title || '');
  return suffix && text.endsWith(suffix) ? text.slice(0, -suffix.length).trim() : text;
}

export function withSuffix(title, suffix) {
  const text = String(title || '').trim();
  if (!suffix || text.endsWith(suffix) || (text + suffix).length > 100) return text;
  return text + suffix;
}

export async function optimizeSeo(channel, topicInfo, script, history) {
  if (channel.contentStyle === 'bedtime') return storySeo(channel, script, topicInfo);
  const suffix = titleSuffixFor(channel);
  const recentTitles = (history.videos || []).slice(-RECENT_TITLES_WINDOW).map(v => stripSuffix(v.title, suffix));
  const narrationExcerpt = script.narration
    ? script.narration.split(/\s+/).slice(0, 220).join(' ')
    : null;

  const prompt = `
You are the SEO optimization specialist for the YouTube channel "${channel.name}" (${channel.niche}).
You did not write this video's script - your only job is the title, description, tags, hashtags, and a first-comment hook that will get this specific video found and clicked.

Topic: ${topicInfo.topic}
Angle: ${topicInfo.angle}
${narrationExcerpt
    ? `Script excerpt (ground your metadata in what the video actually says):\n"${narrationExcerpt}..."`
    : 'This video has no spoken narration (it uses a pre-recorded sing-along track) - base metadata on the topic/angle above.'}
${channel.format === 'short' ? 'This is a YouTube Short - include #shorts in hashtags.' : ''}

Recently published titles on this channel - DO NOT reuse the same subject/angle as any of these. Viewers and YouTube's recommendation system treat near-duplicate titles as repeat content, which hurts reach:
${recentTitles.length ? recentTitles.map(t => `- ${t}`).join('\n') : '(no prior videos yet)'}

Requirements:
${channel.visualStyle === 'cartoon' ? `- Toddler story titles have two parts joined by " | ": first the story's hook in a few words with an exclamation mark (the problem or the funny moment, naming the character), then the habit or skill parents search for (brushing teeth, washing hands, sharing, bedtime, counting 1-10, learning colors). Write the three candidates with different hooks.
  Do not add "Kids Songs" or "#shorts" to the title; that is added later.
` : channel.contentStyle === 'babyLearning' ? `- Toddler titles: start with the rhyme or lesson parents search for, then a specific hook. Prefer a digit or a quiz word (Which, Pick, Guess, Find) and an exclamation mark.
  Do not put "Count" in the title when the recent titles below are already full of counting.
` : ''}- "titles": exactly 3 different title candidates, each under 90 characters, no ALL-CAPS words. Each must name something specific FROM THIS VIDEO: a real place, number, or concrete thing. Longer than 30 characters. Include one number when the video has one.
  Do not attach the fact to a place, country, or person it is not about.
  ${topicInfo.part > 1 ? `This pool item has already been used. One candidate must include "Part ${topicInfo.part}".` : ''}
  Must be a clearly DIFFERENT subject from every recent title - don't just add a year or reword one of them.
- "description": 4-6 sentences. FIRST SENTENCE is the SEO hook (appears in search snippets) and MUST include the main keywords a viewer would type to find this video. Middle sentences give more context and mention 1-2 related things by name. ${channel.contentStyle === 'babyLearning'
    ? 'LAST sentence invites a parent to sing it again. No "smash like" wording.'
    : 'LAST sentence is a factual close. Do not ask for a subscribe, a like, or a follow.'} NO generic "Welcome to my channel" openers.
- "tags": 3-6 specific search-relevant tags (not generic single words like "video" or "fun").
- "hashtags": 3-5 hashtags based on the topic and channel niche.
- "thumbnailText": 2-4 punchy words for the thumbnail overlay (not the full title; no emojis).
- "commentCta": one-sentence question or hook to post as the FIRST COMMENT on the video (from the channel owner). Should invite replies. Keep under 140 chars.

Return JSON: { "titles": ["...", "...", "..."], "description": "...", "tags": ["..."], "hashtags": ["#..."], "thumbnailText": "...", "commentCta": "..." }
`.trim();

  const result = await completeJSON(prompt, {
    maxTokens: 700,
    mock: () => ({
      titles: [
        `${topicInfo.topic} in 50 Seconds`,
        `Why ${topicInfo.topic} Takes 2 Seconds`,
        `${topicInfo.topic} Part ${topicInfo.part || 1}`
      ],
      description: `${topicInfo.topic}. ${topicInfo.angle} Subscribe for more.`,
      tags: ['mock', 'test'], hashtags: ['#shorts'], thumbnailText: 'Wait For It', commentCta: 'Did this surprise you?'
    })
  });
  const recentForCount = (history.videos || []).slice(-20).map((v) => v.title);
  const titleOpts = {
    baby: channel.contentStyle === 'babyLearning',
    countShare: countTitleShare(recentForCount),
    recentTitles
  };
  const choice = pickTitle(result.titles?.length ? result.titles : [result.title], titleOpts);
  result.titleCandidates = choice.scored;
  result.title = fixAllCapsTitle((choice.winner?.title || topicInfo.topic || '').trim());
  console.log(`[seo] titles: ${choice.scored.map((row) => `"${row.title}" ${row.score}`).join(' | ')} -> "${result.title}"`);

  // Up to two corrective rewrite passes for a vague/abstract title or one
  // that's too similar to something recently published. Track all candidates
  // so an inferior final rewrite never overrides a cleaner earlier one.
  const rewritePool = [result.title];
  for (let attempt = 0; attempt < MAX_TITLE_FIX_ATTEMPTS; attempt++) {
    const dup = titleTooSimilar(result.title, recentTitles);
    const vague = !dup && titleLooksVague(result.title);
    if (!dup && !vague) break;

    const reason = dup
      ? `Current title "${result.title}" is too similar to a recently published title on this channel - pick a different specific angle or detail from the topic/script, don't just tweak the wording.`
      : `Current title "${result.title}" reads as vague/abstract, not concrete.`;
    console.warn(`[seo] ${reason} retrying (attempt ${attempt + 1}/${MAX_TITLE_FIX_ATTEMPTS})`);

    try {
      const rewritten = await completeJSON(`
Rewrite ONLY the YouTube title for this ${channel.format}-form video.

Channel: ${channel.name} (${channel.niche})
Topic: ${topicInfo.topic}
Angle: ${topicInfo.angle}
${reason}

Recently published titles to avoid overlapping with:
${recentTitles.map(t => `- ${t}`).join('\n') || '(none)'}

Rules: under 90 characters, no ALL-CAPS words, must name something
specific (a real person, place, event, number, year, or concrete thing).${channel.visualStyle === 'cartoon'
    ? '\nToddler story channel: keep the two-part shape "<hook with the character>! | <habit or skill>". Do not add "Kids Songs" or "#shorts".'
    : channel.contentStyle === 'babyLearning'
    ? '\nToddler channel: start with the rhyme/song/lesson name; no counting, farm or named host unless the video is about them.'
    : ''}

Return JSON: { "title": "..." }
`.trim(), { maxTokens: 200, mock: () => ({ title: `${topicInfo.topic} explained in ${channel.format === 'short' ? '50 seconds' : '7 minutes'}` }) });
      const candidate = fixAllCapsTitle((rewritten.title || '').trim());
      if (candidate) {
        rewritePool.push(candidate);
        result.title = candidate;
      }
    } catch (err) {
      console.warn(`[seo] title rewrite attempt ${attempt + 1}/${MAX_TITLE_FIX_ATTEMPTS} failed:`, err.message);
      break;
    }
  }
  const finalChoice = pickTitle(rewritePool, titleOpts);
  if (finalChoice.winner?.title) result.title = finalChoice.winner.title;
  result.title = withSuffix(stripSuffix(result.title, suffix), suffix);

  result.tags = result.tags || [];
  result.hashtags = result.hashtags || [];
  result.commentCta = result.commentCta || '';
  result.thumbnailText = String(result.thumbnailText || '').replace(/[^\p{L}\p{N}\s'!?&-]/gu, '').trim().slice(0, 40);
  return result;
}
