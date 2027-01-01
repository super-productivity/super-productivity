import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createChatGPTUrl } from './utils.ts';

describe('createChatGPTUrl', () => {
  it('encodes query delimiters (#, &, +, =) so prompts are not truncated or corrupted', () => {
    const prompt = 'Fix #123 & review A+B = C?';
    const url = new URL(createChatGPTUrl(prompt));

    assert.equal(url.origin, 'https://chat.openai.com');
    assert.equal(url.hash, '');
    assert.equal(url.searchParams.get('q'), 'Fix #123 & review A+B = C?');
    assert.deepEqual([...url.searchParams.keys()], ['q']);
  });

  it('replaces dots and hyphens with spaces and encodes the prompt', () => {
    const prompt = 'Plan v1.0 - ship & verify #42';
    const url = new URL(createChatGPTUrl(prompt));

    assert.equal(url.searchParams.get('q'), 'Plan v1 0   ship & verify #42');
  });
});
