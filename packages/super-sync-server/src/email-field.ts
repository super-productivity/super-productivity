import { z } from 'zod';

/**
 * Email address in an unauthenticated request. RFC 5321 allows at most 254
 * characters. Without that limit a single request could make the server hold
 * megabytes: a passkey challenge keeps the address as its key for five minutes,
 * even for an unknown user.
 */
export const EmailField = z
  .string()
  .email('Invalid email format')
  .max(254, 'Invalid email format');
