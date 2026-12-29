import { prisma } from '../db';
import { clearFieldAccount } from '../field-sync/field-sync.store';
import { DeviceService } from './services/device.service';

export const deviceService = new DeviceService();

export const deleteAllUserData = async (userId: number): Promise<void> => {
  await clearFieldAccount(userId);
  await prisma.syncDevice.deleteMany({ where: { userId } });
};

export const deleteExpiredPendingPasskeyRegistrations = async (
  beforeTime: number,
): Promise<number> => {
  const { count } = await prisma.pendingPasskeyRegistration.deleteMany({
    where: { verificationTokenExpiresAt: { lt: BigInt(beforeTime) } },
  });
  return count;
};

/** Accounts that were never verified and have nothing in flight. */
export const deleteAbandonedUnverifiedUsers = async (
  createdBefore: number,
): Promise<number> => {
  const { count } = await prisma.user.deleteMany({
    where: {
      isVerified: 0,
      createdAt: { lt: new Date(createdBefore) },
      pendingPasskeyRegistrations: { none: {} },
      OR: [
        { verificationTokenExpiresAt: null },
        { verificationTokenExpiresAt: { lt: BigInt(Date.now()) } },
      ],
    },
  });
  return count;
};
