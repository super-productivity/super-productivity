import { z } from 'zod';

/**
 * Shared email validator for the unauthenticated auth routes
 * (login/register/recovery/magic-link).
 *
 * RFC 5321 caps a forward-path address at 254 chars. Without an upper bound an
 * unauthenticated caller can hand the server a multi-megabyte "email": the
 * passkey-login challenge Map keys on it and retains it for CHALLENGE_EXPIRY_MS
 * (5 min) even for an unknown user, so uncapped input amplifies into retained
 * heap. Bounding the field closes that at the parse boundary. The over-length
 * message matches the format message so the response never reveals the cap.
 */
export const EmailField = z
  .string()
  .email('Invalid email format')
  .max(254, 'Invalid email format');
