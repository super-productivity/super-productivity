import {
  SuperSyncCaptureClaimResponseSchema,
  SuperSyncCaptureGrantsResponseSchema,
  SuperSyncCaptureTokenResponseSchema,
  SuperSyncCaptureConnectCodeResponseSchema,
  SuperSyncDeleteAllDataResponseSchema,
  SuperSyncDevicesResponseSchema,
  SuperSyncReplaceTokenResponseSchema,
} from '@sp/shared-schema/supersync-http-contract';
import type {
  SuperSyncCaptureClaimResult,
  SuperSyncCaptureGrantList,
  SuperSyncCaptureTokenResult,
  SuperSyncCaptureConnectCodeResult,
  SuperSyncDeviceListResponse,
  SuperSyncReplaceTokenResult,
} from '@sp/sync-providers/super-sync';
import { InvalidDataSPError } from '../../core/errors/sync-errors';

type ValidationIssue = {
  path: readonly PropertyKey[];
  message: string;
};

type SafeParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: ValidationIssue[] } };

type SafeParseSchema<T> = {
  safeParse: (data: unknown) => SafeParseResult<T>;
};

const formatIssuePath = (path: readonly PropertyKey[]): string =>
  path.length > 0 ? `.${path.map((segment) => String(segment)).join('.')}` : '';

const parseResponse = <T>(
  schema: SafeParseSchema<T>,
  data: unknown,
  responseName: string,
): T => {
  const parseResult = schema.safeParse(data);

  if (parseResult.success) {
    return parseResult.data;
  }

  const details = parseResult.error.issues
    .map((issue) => `${responseName}${formatIssuePath(issue.path)}: ${issue.message}`)
    .join('; ');

  throw new InvalidDataSPError(details || `${responseName} is invalid`);
};

/**
 * Validates DevicesResponse from server.
 * Throws InvalidDataSPError if the response structure is invalid.
 */
export const validateDevicesResponse = (data: unknown): SuperSyncDeviceListResponse =>
  parseResponse(
    SuperSyncDevicesResponseSchema,
    data,
    'DevicesResponse',
  ) as SuperSyncDeviceListResponse;

/**
 * Validates DeleteAllDataResponse from server.
 * Throws InvalidDataSPError if the response structure is invalid.
 */
export const validateDeleteAllDataResponse = (data: unknown): { success: boolean } =>
  parseResponse(SuperSyncDeleteAllDataResponseSchema, data, 'DeleteAllDataResponse');

/**
 * Validates ReplaceTokenResponse from server.
 * Throws InvalidDataSPError if the response structure is invalid.
 */
export const validateReplaceTokenResponse = (
  data: unknown,
): SuperSyncReplaceTokenResult =>
  parseResponse(
    SuperSyncReplaceTokenResponseSchema,
    data,
    'ReplaceTokenResponse',
  ) as SuperSyncReplaceTokenResult;

/** Validates the capture claim response; unknown statuses pass through. */
export const validateCaptureClaimResponse = (
  data: unknown,
): SuperSyncCaptureClaimResult =>
  parseResponse(
    SuperSyncCaptureClaimResponseSchema,
    data,
    'CaptureClaimResponse',
  ) as SuperSyncCaptureClaimResult;

export const validateCaptureGrantsResponse = (data: unknown): SuperSyncCaptureGrantList =>
  parseResponse(
    SuperSyncCaptureGrantsResponseSchema,
    data,
    'CaptureGrantsResponse',
  ) as SuperSyncCaptureGrantList;

export const validateCaptureTokenResponse = (
  data: unknown,
): SuperSyncCaptureTokenResult =>
  parseResponse(
    SuperSyncCaptureTokenResponseSchema,
    data,
    'CaptureTokenResponse',
  ) as SuperSyncCaptureTokenResult;

export const validateCaptureConnectCodeResponse = (
  data: unknown,
): SuperSyncCaptureConnectCodeResult =>
  parseResponse(
    SuperSyncCaptureConnectCodeResponseSchema,
    data,
    'CaptureConnectCodeResponse',
  ) as SuperSyncCaptureConnectCodeResult;
