import { describe, expect, it } from 'vitest';
import {
  SuperSyncClientIdSchema,
  SuperSyncDeleteAllDataResponseSchema,
  SuperSyncDevicesResponseSchema,
} from '../src/supersync-http-contract';

describe('SuperSync HTTP contract schemas', () => {
  it('takes the client ids of the app and nothing with other characters', () => {
    expect(SuperSyncClientIdSchema.safeParse('E_abc123').success).toBe(true);
    expect(SuperSyncClientIdSchema.safeParse('a b').success).toBe(false);
    expect(SuperSyncClientIdSchema.safeParse('').success).toBe(false);
  });

  it('refuses a list of devices or a deletion of another shape', () => {
    expect(SuperSyncDevicesResponseSchema.safeParse({ devices: 1 }).success).toBe(false);
    expect(SuperSyncDeleteAllDataResponseSchema.safeParse({}).success).toBe(false);
    expect(SuperSyncDeleteAllDataResponseSchema.parse({ success: true })).toEqual({
      success: true,
    });
  });
});
