import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Logger } from '../logger';
import { authenticate, getAuthUser } from '../middleware';
import { deleteAllUserData, deviceService } from './sync.service';
import { errorMessage } from './sync.routes.payload';

/** What an account can do beside syncing. */
export const syncRoutes = async (fastify: FastifyInstance): Promise<void> => {
  fastify.addHook('preHandler', authenticate);

  fastify.get(
    '/devices',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const devices = await deviceService.listDevices(getAuthUser(req).userId);
        return reply.send({ devices });
      } catch (err) {
        Logger.error(`Get devices error: ${errorMessage(err)}`);
        return reply.status(500).send({ error: 'Internal server error' });
      }
    },
  );

  fastify.delete(
    '/data',
    { config: { rateLimit: { max: 3, timeWindow: '15 minutes' } } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { userId } = getAuthUser(req);
        await deleteAllUserData(userId);
        Logger.audit({ event: 'USER_DATA_DELETED', userId });
        return reply.send({ success: true });
      } catch (err) {
        Logger.error(`Delete user data error: ${errorMessage(err)}`);
        return reply.status(500).send({ error: 'Internal server error' });
      }
    },
  );
};
