import { describe, expect, it } from 'vitest';
import {
  assistantKeyId,
  isSameValue,
  lockForAssistant,
  newAssistantKey,
  printOfEntry,
  unlockForAssistant,
} from '../src';

describe('assistant mailbox', () => {
  it('opens only with the same key, under the same name, and unchanged', async () => {
    const key = newAssistantKey();
    const value = { title: 'Ünïcode 🎁', list: [1, 2] };
    const locked = await lockForAssistant(key, 'request 1', value);
    expect(atob(locked)).not.toContain('title');
    expect(await unlockForAssistant(key, 'request 1', locked)).toEqual(value);
    const broken = `${locked.slice(0, 40)}${locked[40] === 'A' ? 'B' : 'A'}${locked.slice(41)}`;
    for (const [k, name, text] of [
      [newAssistantKey(), 'request 1', locked],
      [key, 'request 2', locked],
      [key, 'request 1', broken],
    ])
      await expect(unlockForAssistant(k, name, text)).rejects.toThrow();
    expect(await lockForAssistant(key, 'request 1', value)).not.toBe(locked);
    expect(await assistantKeyId(key)).not.toContain(key.slice(0, 10));
  });

  it('refuses a small text that unpacks to a huge one', async () => {
    const key = newAssistantKey();
    const locked = await lockForAssistant(key, 'x', 'a'.repeat(65 * 1024 * 1024));
    expect(locked.length).toBeLessThan(200_000);
    await expect(unlockForAssistant(key, 'x', locked)).rejects.toThrow('Too large');
  });

  it('treats empty, missing, zero and false alike, and notices the rest', () => {
    expect(isSameValue(undefined, null)).toBe(true);
    expect(isSameValue([], undefined)).toBe(true);
    expect(isSameValue({ a: 1, b: 0 }, { b: undefined, a: 1 })).toBe(true);
    expect(isSameValue({ a: 1 }, { a: 2 })).toBe(false);
    expect(isSameValue(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(printOfEntry({ a: 1, c: 0 })).toBe(printOfEntry({ a: 1 }));
    expect(printOfEntry({ a: 1, b: 2 }, ['b'])).toBe(printOfEntry({ a: 1 }));
    expect(printOfEntry({ a: 1 })).not.toBe(printOfEntry({ a: 2 }));
  });
});
