/**
 * Real-PostgreSQL races of sign-up on a server without SMTP (#10591): the
 * PGlite tests run one transaction at a time and cannot show these.
 *
 * Prerequisites and run: see registration-races.integration.spec.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';

import { disconnectDb } from '../../src/db';
import {
  AccountNameTakenError,
  createInvite,
  createOwnerAccount,
  redeemInvite,
} from '../../src/private-install/private-install.store';

const DATABASE_URL = process.env.DATABASE_URL;
const describeWithDb = DATABASE_URL ? describe : describe.skip;
// Names: lowercase, a letter, at most 32 characters.
const PREFIX = `race${Date.now().toString(36)}`;
let credentialSeq = 0;

const passkey = () => ({
  credentialId: Buffer.from(`${PREFIX}-credential-${++credentialSeq}`),
  publicKey: Buffer.from('public-key'),
  counter: BigInt(0),
  transports: null,
});

describeWithDb('Private install races (PostgreSQL)', () => {
  let observer: PrismaClient;
  let inviterId: number;

  beforeAll(async () => {
    observer = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  });

  afterEach(async () => {
    await observer.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
  });

  afterAll(async () => {
    await observer.user.deleteMany({ where: { email: { startsWith: PREFIX } } });
    await observer.$disconnect();
    await disconnectDb();
  });

  const addInviter = async (): Promise<number> =>
    (await observer.user.create({ data: { email: `${PREFIX}-owner`, isVerified: 1 } }))
      .id;

  it('redeems one invite at most once when used concurrently', async () => {
    inviterId = await addInviter();
    const invite = (await createInvite(inviterId))!;

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        redeemInvite(invite.token, `${PREFIX}-u${i}`, passkey(), null),
      ),
    );

    const created = results.filter((r) => r.status === 'fulfilled' && r.value !== null);
    expect(created).toHaveLength(1);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await observer.invite.count({ where: { createdBy: inviterId } })).toBe(0);
  });

  it('gives a name to one of two invites racing for it, and keeps the other', async () => {
    inviterId = await addInviter();
    const first = (await createInvite(inviterId))!;
    const second = (await createInvite(inviterId))!;
    const name = `${PREFIX}-same`;

    const results = await Promise.allSettled([
      redeemInvite(first.token, name, passkey(), null),
      redeemInvite(second.token, name, passkey(), null),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      AccountNameTakenError,
    );
    // The losing invite rolled back with its account, so it still works.
    expect(await observer.invite.count({ where: { createdBy: inviterId } })).toBe(1);
    expect(await observer.user.count({ where: { email: name } })).toBe(1);
  });

  it('creates one owner when setups race on an empty server', async (ctx) => {
    // Setup only works while no verified account exists. On a database other
    // suites share, that may not hold; the race is then not observable here.
    if ((await observer.user.count({ where: { isVerified: 1 } })) > 0) ctx.skip();

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        createOwnerAccount(`${PREFIX}-owner${i}`, passkey()),
      ),
    );

    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await observer.user.count({ where: { isVerified: 1 } })).toBe(1);
  });
});
