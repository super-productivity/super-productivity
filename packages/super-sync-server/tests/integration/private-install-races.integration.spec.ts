/**
 * Real-PostgreSQL races of sign-up on a server without SMTP (#10591): the
 * PGlite tests run one transaction at a time and cannot show these.
 *
 * Runs in a schema of its own (copied from the migrated public tables), so the
 * owner-setup race always sees an empty server, whatever other suites left in
 * the shared database.
 *
 * Prerequisites and run: see registration-races.integration.spec.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';

const env = vi.hoisted(() => {
  const baseUrl = process.env.DATABASE_URL;
  const schema = `private_install_race_${Date.now().toString(36)}_${process.pid}`;
  if (baseUrl) {
    // src/db reads this when it is imported below.
    process.env.DATABASE_URL = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}schema=${schema}`;
  }
  return { baseUrl, schema };
});

import { disconnectDb } from '../../src/db';
import {
  AccountNameTakenError,
  createInvite,
  createOwnerAccount,
  redeemInvite,
  setOwner,
} from '../../src/private-install/private-install.store';

// Skips only locally without a database; CI must run it.
if (!env.baseUrl && process.env.CI) {
  throw new Error('DATABASE_URL is required for this integration test in CI');
}
const describeWithDb = env.baseUrl ? describe : describe.skip;
let credentialSeq = 0;

const passkey = (credentialId = `credential-${++credentialSeq}`) => ({
  credentialId: Buffer.from(credentialId),
  publicKey: Buffer.from('public-key'),
  counter: BigInt(0),
  transports: null,
});

describeWithDb('Private install races (PostgreSQL)', () => {
  let admin: PrismaClient;
  const q = (table: string): string => `"${env.schema}"."${table}"`;

  beforeAll(async () => {
    admin = new PrismaClient({ datasources: { db: { url: env.baseUrl } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${env.schema}"`);
    for (const table of ['users', 'passkeys', 'invites', 'install_owner']) {
      await admin.$executeRawUnsafe(
        `CREATE TABLE ${q(table)} (LIKE public."${table}" INCLUDING ALL)`,
      );
    }
    // The CHECK lives only in the migration SQL: Prisma can't model it, so a
    // database built with `prisma db push` (as CI builds it) lacks it and the
    // copy above would too. Add it here so the singleton test checks the
    // migration's table; on a migrated database it is a harmless duplicate.
    await admin.$executeRawUnsafe(
      `ALTER TABLE ${q('install_owner')} ADD CONSTRAINT install_owner_singleton_only CHECK (singleton)`,
    );
  });

  beforeEach(async () => {
    await admin.$executeRawUnsafe(
      `TRUNCATE ${q('invites')}, ${q('install_owner')}, ${q('passkeys')}, ${q('users')}`,
    );
  });

  afterAll(async () => {
    await disconnectDb();
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${env.schema}" CASCADE`);
    await admin.$disconnect();
  });

  const count = async (sql: string): Promise<number> =>
    Number(
      (
        await admin.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n ${sql}`)
      )[0].n,
    );
  const addUser = async (email: string): Promise<number> =>
    (
      await admin.$queryRawUnsafe<Array<{ id: number }>>(
        `INSERT INTO ${q('users')} (email, is_verified) VALUES ('${email}', 1) RETURNING id`,
      )
    )[0].id;
  const addInviter = async (): Promise<number> => {
    const id = await addUser('inviter');
    await admin.$executeRawUnsafe(
      `INSERT INTO ${q('install_owner')} (user_id) VALUES (${id})`,
    );
    return id;
  };

  it('creates one owner when setups race on an empty server', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => createOwnerAccount(`owner${i}`, passkey())),
    );

    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(await count(`FROM ${q('users')} WHERE is_verified = 1`)).toBe(1);
    expect(await count(`FROM ${q('install_owner')}`)).toBe(1);
  });

  it('redeems one invite at most once when used concurrently', async () => {
    const inviterId = await addInviter();
    const invite = (await createInvite(inviterId))!;

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        redeemInvite(invite.token, `user${i}`, passkey(), null),
      ),
    );

    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      results.filter((r) => r.status === 'fulfilled' && r.value !== null),
    ).toHaveLength(1);
    expect(await count(`FROM ${q('invites')}`)).toBe(0);
    expect(await count(`FROM ${q('install_owner')}`)).toBe(1);
  });

  it('gives a name to one of two invites racing for it, and keeps the other', async () => {
    const inviterId = await addInviter();
    const first = (await createInvite(inviterId))!;
    const second = (await createInvite(inviterId))!;

    const results = await Promise.allSettled([
      redeemInvite(first.token, 'same', passkey(), null),
      redeemInvite(second.token, 'same', passkey(), null),
    ]);

    const rejected = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(AccountNameTakenError);
    // The losing invite rolled back with its account, so it still works.
    expect(await count(`FROM ${q('invites')}`)).toBe(1);
    expect(await count(`FROM ${q('users')} WHERE email = 'same'`)).toBe(1);
  });

  it('keeps one owner when set-owner runs concurrently', async () => {
    const ids = await Promise.all(['a', 'b', 'c', 'd'].map((n) => addUser(n)));
    const results = await Promise.all(ids.map((id) => setOwner(id)));

    expect(results.every(Boolean)).toBe(true);
    expect(await count(`FROM ${q('install_owner')}`)).toBe(1);
  });

  it('never lets two owners exist, whatever writes the table', async () => {
    const [a, b] = await Promise.all(['a', 'b'].map((n) => addUser(n)));
    await admin.$executeRawUnsafe(
      `INSERT INTO ${q('install_owner')} (user_id) VALUES (${a})`,
    );
    await expect(
      admin.$executeRawUnsafe(
        `INSERT INTO ${q('install_owner')} (singleton, user_id) VALUES (false, ${b})`,
      ),
    ).rejects.toThrow();
    await expect(
      admin.$executeRawUnsafe(
        `INSERT INTO ${q('install_owner')} (user_id) VALUES (${b})`,
      ),
    ).rejects.toThrow();
  });

  it('reports only a name clash as a taken name', async () => {
    const inviterId = await addInviter();
    const first = (await createInvite(inviterId))!;
    const second = (await createInvite(inviterId))!;
    await redeemInvite(first.token, 'one', passkey('dup'), null);

    // Another unique constraint (the credential id) is an error, not "taken".
    const err = await redeemInvite(second.token, 'two', passkey('dup'), null).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AccountNameTakenError);
    expect(await count(`FROM ${q('invites')}`)).toBe(1);
  });
});
