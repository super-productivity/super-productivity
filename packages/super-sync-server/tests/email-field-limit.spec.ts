import { describe, it, expect } from 'vitest';
import { EmailField } from '../src/email-field';

/**
 * Regression for the unauthenticated memory-amplification on the email auth
 * routes: the passkey-login challenge Map keys on the submitted email and
 * retains it for 5 minutes even for an unknown user, so an uncapped email let
 * a caller retain arbitrary heap. EmailField bounds every email route; before
 * the cap, `z.string().email()` accepts an arbitrarily long address.
 */
describe('EmailField length cap', () => {
  it('accepts a normal address', () => {
    expect(EmailField.safeParse('user@example.com').success).toBe(true);
  });

  it('rejects an address longer than the RFC 5321 limit (254)', () => {
    const tooLong = 'a'.repeat(300) + '@example.com';
    expect(EmailField.safeParse(tooLong).success).toBe(false);
  });

  it('rejects a multi-megabyte address (the amplification input) quickly', () => {
    const massive = 'a'.repeat(1024 * 1024) + '@example.com';
    const start = Date.now();
    expect(EmailField.safeParse(massive).success).toBe(false);
    // Bounded input is cheap to reject (no catastrophic backtracking).
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
