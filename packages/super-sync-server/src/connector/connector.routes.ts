import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authenticate, getAuthUser } from '../middleware';
import {
  claimRequests,
  CopyRefusal,
  MAX_COPY_CHARS,
  MAX_RESULT_CHARS,
  saveCopy,
} from './copy.store';
import { KEY_ID_PATTERN } from './connector-key';

/** `/api/assistant/*`: the app leaves its locked copy and fetches what assistants asked for. */

const Id = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);
const KeyId = z.string().regex(KEY_ID_PATTERN);
const Locked = z.string().regex(/^[A-Za-z0-9+/]+=*$/);
const ByArchive = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ archiveYoung: value.optional(), archiveOld: value.optional() }).strict();

const CopySchema = z.object({
  keyId: KeyId,
  deviceId: Id,
  base: Id,
  part: z.number().int().min(0).max(1000),
  seq: z.number().int().min(0),
  included: z.array(z.string().min(1).max(100)).max(1000),
  pending: z.array(z.string().min(1).max(100)).max(1000),
  live: Locked,
  archives: ByArchive(Locked),
  prints: ByArchive(z.string().max(100)),
  done: z.array(z.object({ id: Id, locked: Locked.max(MAX_RESULT_CHARS) })).max(100),
});
const ClaimSchema = z.object({ keyId: KeyId, deviceId: Id });

const STATUS: Record<CopyRefusal, number> = {
  no_copy_wanted: 410,
  key_mismatch: 412,
  older: 409,
  send_full: 409,
  send_archives: 409,
  not_leased: 409,
  too_large: 413,
};

export const connectorRoutes = async (fastify: FastifyInstance): Promise<void> => {
  fastify.addHook('preHandler', authenticate);
  // Task text never gets here unlocked, but its size and shape are not for the log either.
  const invalid = (reply: FastifyReply): FastifyReply =>
    reply.code(400).send({ error: 'Invalid body' });

  fastify.post(
    '/copy',
    {
      bodyLimit: MAX_COPY_CHARS + 1024 * 1024,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async (req: FastifyRequest, reply) => {
      const parsed = CopySchema.safeParse(req.body);
      if (!parsed.success) return invalid(reply);
      const { archives, prints, ...rest } = parsed.data;
      const result = await saveCopy(getAuthUser(req).userId, {
        ...rest,
        archives: archives as Record<string, string>,
        prints: prints as Record<string, string>,
      });
      return result === 'saved'
        ? reply.send({ status: result })
        : reply.code(STATUS[result]).send({ error: result });
    },
  );
  fastify.post('/claim', async (req: FastifyRequest, reply) => {
    const parsed = ClaimSchema.safeParse(req.body);
    if (!parsed.success) return invalid(reply);
    const { deviceId, keyId } = parsed.data;
    const result = await claimRequests(getAuthUser(req).userId, deviceId, keyId);
    return reply.send(
      result ?? { requests: [], leaseMs: 0, isBehind: false, isWanted: false },
    );
  });
};
