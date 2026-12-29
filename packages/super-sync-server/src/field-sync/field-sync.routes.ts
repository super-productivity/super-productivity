import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, getAuthUser } from '../middleware';
import { Logger } from '../logger';
import {
  isSingleTokenGzipEncoding,
  parseCompressedJsonBody,
} from '../sync/compressed-body-parser';
import {
  createRawBodyLimitPreParsingHook,
  createValidationErrorResponse,
  errorMessage,
  MAX_COMPRESSED_SIZE_OPS,
  MAX_DECOMPRESSED_SIZE_OPS,
  MAX_RAW_BODY_SIZE_OPS,
  sendCompressedBodyParseFailure,
} from '../sync/sync.routes.payload';
import { getWsConnectionService } from '../sync/services/websocket-connection.service';
import { parseAppVersion } from '../sync/checkpoint-gate';
import { getSyncService } from '../sync/sync.service';
import { SYNC_ERROR_CODES } from '../sync/sync.types';
import {
  clearFieldAccount,
  exchangeFieldRows,
  FieldIncompleteError,
  FieldQuotaError,
} from './field-sync.store';
import { MoveRefusedError, moveStateOf } from './field-move';

export const FIELD_MAX_ROWS = 1000;

const RequestSchema = z.object({
  clientId: z.string().min(1).max(255),
  life: z.string().max(64).optional(),
  since: z.number().int().min(0),
  mark: z
    .string()
    .regex(/^\d{1,15}:[\w-]{1,64}$/)
    .optional(),
  rows: z
    .array(
      z.tuple([
        z.string().min(1).max(400),
        z.number().int().min(0),
        // Ciphertext only: salt, IV and tag alone are 44 bytes, so plain text of a
        // client without a key does not pass by accident.
        z
          .string()
          .min(60)
          .regex(/^[A-Za-z0-9+/]+={0,2}$/),
      ]),
    )
    .max(FIELD_MAX_ROWS),
  replaces: z
    .object({
      life: z.string().min(16).max(64),
      from: z.number().int().min(0).max(10_000_000),
      isLast: z.boolean(),
    })
    .optional(),
  endsLogAt: z.number().int().min(0).optional(),
});

/** "Delete all data" of an account means the rows too. */
export const clearFieldRowsWithAccount = async (
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<void> => {
  if (req.method !== 'DELETE' || req.routeOptions.url !== '/api/sync/data') return;
  if (reply.statusCode === 200) await clearFieldAccount(getAuthUser(req).userId);
};

export const fieldSyncRoutes = async (fastify: FastifyInstance): Promise<void> => {
  fastify.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (req, body: Buffer, done) => {
      if (isSingleTokenGzipEncoding(req.headers['content-encoding'])) {
        done(null, body);
        return;
      }
      try {
        done(null, JSON.parse(body.toString('utf-8')));
      } catch (err) {
        done(Object.assign(err as Error, { statusCode: 400 }), undefined);
      }
    },
  );
  fastify.addHook('preHandler', authenticate);

  fastify.get('/move', async (req) => {
    const { clientId, appVersion } = req.query as Record<string, string | undefined>;
    const { userId } = getAuthUser(req);
    // Every device asks, also after the move, when nothing else says which version it has.
    if (clientId && clientId.length <= 255)
      getSyncService().touchDevice(userId, clientId, parseAppVersion(appVersion) ?? null);
    return { state: await moveStateOf(userId, { clientId, appVersion }) };
  });

  fastify.post(
    '/',
    {
      bodyLimit: MAX_RAW_BODY_SIZE_OPS,
      preParsing: createRawBodyLimitPreParsingHook(
        MAX_COMPRESSED_SIZE_OPS,
        MAX_RAW_BODY_SIZE_OPS,
      ),
      config: { rateLimit: { max: 200, timeWindow: '1 minute' } },
    },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { userId } = getAuthUser(req);
      let { body } = req;
      if (isSingleTokenGzipEncoding(req.headers['content-encoding'])) {
        const limits = {
          maxCompressedSize: MAX_COMPRESSED_SIZE_OPS,
          maxDecompressedSize: MAX_DECOMPRESSED_SIZE_OPS,
        };
        const parsed = await parseCompressedJsonBody(
          body,
          req.headers['content-transfer-encoding'] as string | undefined,
          limits,
        );
        if (!parsed.ok)
          return sendCompressedBodyParseFailure(reply, userId, parsed, {
            payloadLabel: 'upload',
            decompressFailureLabel: 'ops upload',
            ...limits,
          });
        ({ body } = parsed);
      }
      const request = RequestSchema.safeParse(body);
      if (!request.success)
        return reply
          .status(400)
          .send(createValidationErrorResponse(request.error.issues));
      const { clientId, ...exchange } = request.data;
      if (new Set(exchange.rows.map(([id]) => id)).size !== exchange.rows.length)
        return reply.status(400).send({ error: 'The same row twice' });
      try {
        const answer = await exchangeFieldRows(userId, exchange);
        if (answer.landed?.length)
          getWsConnectionService().notifyNewOps(
            userId,
            clientId,
            answer.landed.reduce((max, v) => Math.max(max, v), answer.cursor),
          );
        Logger.info(
          `[user:${userId}] Field sync: ${exchange.rows.length} sent, ` +
            `${answer.landed ? 'landed' : 'none landed'}, ${answer.news.length} news`,
        );
        return reply.send(answer);
      } catch (err) {
        if (err instanceof FieldQuotaError)
          return reply.status(413).send({
            error: err.message,
            errorCode: SYNC_ERROR_CODES.STORAGE_QUOTA_EXCEEDED,
            storageUsedBytes: err.used,
            storageQuotaBytes: err.quota,
          });
        if (err instanceof FieldIncompleteError || err instanceof MoveRefusedError)
          return reply.status(409).send({ error: err.message });
        Logger.error(`Field sync error: ${errorMessage(err)}`);
        return reply.status(500).send({ error: 'Internal server error' });
      }
    },
  );
};
