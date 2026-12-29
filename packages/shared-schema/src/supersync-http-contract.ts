import { z } from 'zod';
import {
  SUPER_SYNC_CLIENT_ID_REGEX,
  SUPER_SYNC_MAX_CLIENT_ID_LENGTH,
} from './supersync-http-constants';

export const SuperSyncClientIdSchema = z
  .string()
  .min(1)
  .max(SUPER_SYNC_MAX_CLIENT_ID_LENGTH)
  .regex(
    SUPER_SYNC_CLIENT_ID_REGEX,
    'clientId must be alphanumeric with underscores/hyphens only',
  );

export const SuperSyncDeviceSchema = z
  .object({
    clientId: SuperSyncClientIdSchema,
    /** Unix ms of the device's last sync activity (upload or download). */
    lastSeenAt: z.number(),
  })
  .passthrough();

export const SuperSyncDevicesResponseSchema = z
  .object({
    devices: z.array(SuperSyncDeviceSchema),
  })
  .passthrough();

export const SuperSyncReplaceTokenResponseSchema = z
  .object({
    token: z.string().min(1),
  })
  .passthrough();

export const SuperSyncDeleteAllDataResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .passthrough();

export const SuperSyncCaptureItemSchema = z
  .object({
    itemId: z.string().min(1),
    taskId: z.string().min(1),
    ciphertext: z.string().min(1),
    createdAt: z.number(),
  })
  .passthrough();

export const SuperSyncCaptureClaimResponseSchema = z
  .object({
    status: z.string(),
    items: z.array(SuperSyncCaptureItemSchema).optional(),
  })
  .passthrough();

export const SuperSyncCaptureGrantSchema = z
  .object({
    id: z.string().min(1),
    clientName: z.string(),
    createdAt: z.number(),
    lastUsedAt: z.number().nullable(),
    expiresAt: z.number(),
    pendingCount: z.number(),
  })
  .passthrough();

export const SuperSyncCaptureGrantsResponseSchema = z
  .object({
    grants: z.array(SuperSyncCaptureGrantSchema),
    // Optional: older servers do not send it.
    otherPendingCount: z.number().optional(),
  })
  .passthrough();

export const SuperSyncCaptureTokenResponseSchema = z
  .object({
    token: z.string().min(1),
    grant: SuperSyncCaptureGrantSchema,
  })
  .passthrough();

export const SuperSyncCaptureConnectCodeResponseSchema = z
  .object({
    code: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/),
    expiresAt: z.number().int().positive(),
  })
  .loose();
