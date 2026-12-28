import { describe, expect, it } from 'vitest';
import { getHash } from './hash';

describe('getHash', () => {
  // The IDs in the notes come from it, and all computers have to plan the same ones.
  it.each([
    ['a', 7929297801672961],
    ['b', 8684336938537663],
    ['revenge', 4051478007546757],
    ['revenue', 8309097637345594],
  ])(
    'gives %j the number that the author of the function has published',
    (text, hash) => {
      expect(getHash(text)).toBe(hash);
    },
  );
});
