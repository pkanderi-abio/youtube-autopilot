import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { missingScopes, REQUIRED_SCOPES, COMMENT_SCOPE } from '../src/lib/youtube.js';

const all = Object.keys(REQUIRED_SCOPES);

describe('missingScopes', () => {
  it('finds nothing missing when Google granted every required scope', () => {
    assert.deepEqual(missingScopes(all.join(' ')), []);
    assert.deepEqual(missingScopes(all), []);
  });
  it('flags the comment scope when it was unticked on the consent screen', () => {
    const granted = all.filter((s) => s !== COMMENT_SCOPE).join(' ');
    assert.deepEqual(missingScopes(granted), [COMMENT_SCOPE]);
  });
  it('treats an empty or absent scope string as nothing granted', () => {
    assert.deepEqual(missingScopes(undefined), all);
    assert.deepEqual(missingScopes(''), all);
  });
});
