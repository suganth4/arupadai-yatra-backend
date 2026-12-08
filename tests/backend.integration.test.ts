import { randomInt, randomUUID } from 'node:crypto';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { createRequire } from 'node:module';
import type { FormatsPlugin } from 'ajv-formats';
import request, { type Response, type Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../prisma/seed.ts';
import { createApp } from '../src/app.ts';
import { createDatabase } from '../src/config/database.ts';
import { readEnv } from '../src/config/env.ts';
import { apiDocument, apiOperations } from '../src/config/openapi.ts';
import { MockSmsProvider } from '../src/modules/auth/sms.ts';
import { cleanRemovedReceipts } from '../src/modules/receipts/receipts.service.ts';
import { LocalStorage } from '../src/modules/receipts/storage.ts';
import { MAX_PAISE } from '../src/utils/validation.ts';

type Session = {
  accessToken: string;
  refreshToken: string;
  user: { id: string; displayName: string; mobileNumber: string };
};

const testDatabase = process.env.TEST_DATABASE_URL;
const formats = createRequire(import.meta.url)('ajv-formats') as FormatsPlugin;
const at = '2027-01-15T04:00:00.000Z';
const day = '2027-01-15';
const newPhone = () =>
  `+919${randomInt(0, 10 ** 9)
    .toString()
    .padStart(9, '0')}`;
const secrets = {
  JWT_SECRET: 'jwt-secret-for-isolated-tests-only-0000',
  OTP_HMAC_SECRET: 'otp-secret-for-isolated-tests-only-0000',
  TOKEN_HMAC_SECRET: 'token-secret-for-isolated-tests-only-00',
};

function buildEnv(url: string, dir: string, overrides: NodeJS.ProcessEnv = {}) {
  return readEnv({
    ...secrets,
    NODE_ENV: 'test',
    DATABASE_URL: url,
    DIRECT_URL: url,
    WEB_ORIGIN: 'http://localhost:3000',
    INVITE_WEB_ORIGIN: 'http://localhost:3000',
    LOG_LEVEL: 'silent',
    SMS_PROVIDER: 'mock',
    ALLOW_MOCK_SMS: 'true',
    SWAGGER_ENABLED: 'true',
    RECEIPT_STORAGE: 'local',
    RECEIPT_LOCAL_DIR: dir,
    SMS_GLOBAL_HOURLY_LIMIT: '10000',
    TRUST_PROXY: 'loopback',
    ...overrides,
  });
}

it('rejects a mock production configuration', () => {
  const base = buildEnv('postgresql://localhost:5432/unused_test', '/tmp/unused');
  expect(() =>
    readEnv({
      ...secrets,
      NODE_ENV: 'production',
      DATABASE_URL: base.DATABASE_URL,
      DIRECT_URL: base.DIRECT_URL,
      WEB_ORIGIN: 'https://example.test',
      INVITE_WEB_ORIGIN: 'https://example.test',
      SMS_PROVIDER: 'mock',
      ALLOW_MOCK_SMS: 'true',
      RECEIPT_STORAGE: 'external',
    }),
  ).toThrow('SMS_PROVIDER');
});

it('allows the dummy login code in development with mock SMS', () => {
  const env = buildEnv('postgresql://localhost:5432/unused_test', '/tmp/unused', {
    NODE_ENV: 'development',
    DEV_LOGIN_OTP: '123456',
  });
  expect(env.DEV_LOGIN_OTP).toBe('123456');
});

it.each([
  { NODE_ENV: 'production', SMS_PROVIDER: 'external', RECEIPT_STORAGE: 'external' },
  { NODE_ENV: 'development', SMS_PROVIDER: 'external' },
  { NODE_ENV: 'test', SMS_PROVIDER: 'mock' },
])('rejects the dummy login code with $NODE_ENV and $SMS_PROVIDER SMS', (settings) => {
  expect(() =>
    buildEnv('postgresql://localhost:5432/unused_test', '/tmp/unused', {
      ...settings,
      WEB_ORIGIN: 'https://example.test',
      INVITE_WEB_ORIGIN: 'https://example.test',
      DEV_LOGIN_OTP: '123456',
    }),
  ).toThrow('DEV_LOGIN_OTP');
});

it.each([
  'postgresql://example.test:5432/unused_test',
  'postgresql://localhost:5432/unused_test?host=example.test',
])('rejects the dummy login code with a remote database', (url) => {
  expect(() =>
    buildEnv(url, '/tmp/unused', { NODE_ENV: 'development', DEV_LOGIN_OTP: '123456' }),
  ).toThrow('DEV_LOGIN_OTP');
});

describe.skipIf(!testDatabase)('backend against isolated PostgreSQL', () => {
  let db: ReturnType<typeof createDatabase>;
  let secondDb: ReturnType<typeof createDatabase>;
  let client: ReturnType<typeof request>;
  let second: ReturnType<typeof request>;
  let dir: string;
  let env: ReturnType<typeof buildEnv>;
  const sent = new Map<string, string>();
  const responses = new Set<string>();
  const ajv = new Ajv({ strict: false, allErrors: true });
  formats(ajv);
  const testIp = `198.18.${randomInt(1, 255)}.${randomInt(1, 255)}`;

  beforeAll(async () => {
    if (!testDatabase) return;
    dir = await mkdtemp(join(tmpdir(), 'arupadai-receipts-test-'));
    env = buildEnv(testDatabase, dir);
    db = createDatabase(testDatabase);
    secondDb = createDatabase(testDatabase);
    const sms = new MockSmsProvider((phone, code) => sent.set(phone, code));
    client = request(createApp(env, db, { sms }));
    second = request(createApp(env, secondDb, { sms }));
    await seed(db);
    await seed(db);
  }, 20_000);

  afterAll(async () => {
    await Promise.all([db?.$disconnect(), secondDb?.$disconnect()]);
  });

  function call(
    name: string,
    options: {
      session?: Session;
      ids?: Record<string, string>;
      body?: object;
      key?: string;
      expected?: number;
      query?: Record<string, string>;
      app?: typeof client;
      noKey?: boolean;
    } = {},
  ): Test {
    const entry = apiOperations.get(name)!;
    const path = entry.path.replace(/\{(\w+)\}/g, (_part, key) => options.ids?.[key] ?? randomUUID());
    const prefix = ['health', 'ready'].includes(name) ? '' : '/api/v1';
    const test = (options.app ?? client)[entry.method](prefix + path).set('X-Forwarded-For', testIp);
    if (options.session) test.set('Authorization', `Bearer ${options.session.accessToken}`);
    if (options.query) test.query(options.query);
    if (!options.noKey && entry.spec.parameters?.some((parameter) => parameter.name === 'Idempotency-Key')) {
      test.set('Idempotency-Key', options.key ?? randomUUID());
    }
    if (options.body) {
      const schema = entry.spec.requestBody?.content['application/json']?.schema;
      if (schema && (!options.expected || options.expected < 300)) {
        const verifies = ajv.compile({ ...schema, components: apiDocument.components });
        expect(verifies(options.body), `${name}: ${JSON.stringify(verifies.errors)}`).toBe(true);
      }
      test.send(options.body);
    }
    return test;
  }

  function validate(name: string, expected: number, response: Response) {
    expect(response.status, `${name}: ${response.text}`).toBe(expected);
    const schema = apiOperations.get(name)!.spec.responses[expected].content?.['application/json'].schema;
    if (!schema) throw new Error(`Missing response schema for ${name} ${expected}`);
    const validates = ajv.compile({ ...schema, components: apiDocument.components });
    expect(validates(response.body), `${name}: ${JSON.stringify(validates.errors)}`).toBe(true);
    if (expected < 300) responses.add(name);
    return response.body.data;
  }

  async function run(name: string, options: Parameters<typeof call>[1] = {}) {
    const defaultStatus = Number(
      Object.keys(apiOperations.get(name)!.spec.responses).find((status) => status.startsWith('2')),
    );
    return validate(name, options.expected ?? defaultStatus, await call(name, options));
  }

  async function startOtp(mobileNumber: string) {
    const response = await run('requestOtp', { body: { mobileNumber } });
    expect(sent.get(mobileNumber)).toMatch(/^\d{6}$/);
    expect(response).toMatchObject({ expiresIn: 300, resendAfter: 60 });
    return { challengeId: response.challengeId, otp: sent.get(mobileNumber)! };
  }

  async function account(displayName: string, mobileNumber = newPhone()): Promise<Session> {
    const otp = await startOtp(mobileNumber);
    const verified = await run('verifyOtp', { body: otp });
    expect(verified.profileRequired).toBe(true);
    return run('completeProfile', { body: { registrationToken: verified.registrationToken, displayName } });
  }

  async function newTrip(session: Session, key?: string) {
    return run('createTrip', {
      session,
      key,
      body: {
        name: 'Arupadai Yatra',
        startPlace: 'Chennai',
        startDate: day,
        endDate: day,
        defaultTargetPaise: '10000',
        childDefaultTargetPaise: '5000',
        organizerParticipates: false,
      },
    });
  }

  it('authenticates first-time and returning users and enforces OTP, profile, and session state', async () => {
    const mobileNumber = newPhone();
    const challenge = await startOtp(mobileNumber);
    expect(await db.user.count({ where: { mobileNumber } })).toBe(0);
    expect(await db.tripMember.count({ where: { contactPhone: mobileNumber } })).toBe(0);
    const cooldown = await call('requestOtp', { body: { mobileNumber } });
    validate('requestOtp', 429, cooldown);
    expect(Number(cooldown.headers['retry-after'])).toBeGreaterThan(0);
    const wrong = challenge.otp === '000000' ? '000001' : '000000';
    for (let attempt = 1; attempt <= 5; attempt++) {
      await run('verifyOtp', { body: { ...challenge, otp: wrong }, expected: 401 });
    }
    await run('verifyOtp', { body: challenge, expected: 401 });
    expect(await db.otpChallenge.findUnique({ where: { id: challenge.challengeId } })).toMatchObject({
      attemptCount: 5,
      status: 'SENT',
    });

    const expired = await startOtp(newPhone());
    await db.otpChallenge.update({
      where: { id: expired.challengeId },
      data: {
        createdAt: new Date(Date.now() - 600_000),
        expiresAt: new Date(Date.now() - 300_000),
      },
    });
    await run('verifyOtp', { body: expired, expected: 401 });
    expect(await db.otpChallenge.findUnique({ where: { id: expired.challengeId } })).toMatchObject({
      status: 'SENT',
      consumedAt: null,
    });

    const concurrent = await startOtp(newPhone());
    const verifies = await Promise.all([
      call('verifyOtp', { body: concurrent }),
      call('verifyOtp', { body: concurrent, app: second }),
    ]);
    const success = verifies.find((row) => row.status === 200)!;
    validate(
      'verifyOtp',
      401,
      verifies.find((row) => row.status === 401)!,
    );
    const verified = validate('verifyOtp', 200, success);
    const profile = { registrationToken: verified.registrationToken, displayName: 'Saravanan', locale: 'ta' };
    const attempts = await Promise.all([
      call('completeProfile', { body: profile }),
      call('completeProfile', { body: profile, app: second }),
    ]);
    const session: Session = validate(
      'completeProfile',
      201,
      attempts.find((row) => row.status === 201)!,
    );
    validate(
      'completeProfile',
      401,
      attempts.find((row) => row.status === 401)!,
    );
    expect(await db.user.count({ where: { mobileNumber: session.user.mobileNumber } })).toBe(1);
    expect(await db.session.count({ where: { userId: session.user.id } })).toBe(1);
    expect(await run('getMe', { session })).toMatchObject({ id: session.user.id, locale: 'ta' });
    expect(await run('updateMe', { session, body: { displayName: 'Saravanan S' } })).toMatchObject({
      displayName: 'Saravanan S',
    });
    await run('updateMe', { session, body: { mobileNumber: newPhone() }, expected: 400 });

    await db.otpChallenge.update({
      where: { id: concurrent.challengeId },
      data: {
        createdAt: new Date(Date.now() - 70_000),
      },
    });
    const returning = await startOtp(session.user.mobileNumber);
    const login = await run('verifyOtp', { body: returning });
    expect(login.session.user.id).toBe(session.user.id);
    expect(await db.tripMember.count({ where: { userId: session.user.id } })).toBe(0);
    const rotated = await run('refreshSession', { body: { refreshToken: session.refreshToken } });
    await run('getMe', { session, expected: 401 });
    await run('refreshSession', { body: { refreshToken: session.refreshToken }, expected: 401 });
    await run('getMe', { session: rotated, expected: 401 });
    expect(await run('logout', { session: login.session })).toEqual({ ok: true });
    await run('getMe', { session: login.session, expected: 401 });
    await run('getMe', { session: { ...session, accessToken: 'invalid' }, expected: 401 });
    await db.user.update({ where: { id: session.user.id }, data: { status: 'DISABLED' } });
    await db.otpChallenge.update({
      where: { id: returning.challengeId },
      data: { createdAt: new Date(Date.now() - 70_000) },
    });
    await run('verifyOtp', { body: await startOtp(session.user.mobileNumber), expected: 401 });
  }, 30_000);

  it('persists provider failure and enforces the global send budget', async () => {
    const phone = newPhone();
    const failing = request(
      createApp(env, db, {
        sms: {
          kind: 'mock',
          async send() {
            throw new Error('provider unavailable');
          },
        },
      }),
    );
    await run('requestOtp', { body: { mobileNumber: phone }, app: failing, expected: 503 });
    expect(await db.otpChallenge.findFirst({ where: { mobileNumber: phone } })).toMatchObject({
      status: 'FAILED',
    });
    const limited = request(createApp({ ...env, SMS_GLOBAL_HOURLY_LIMIT: 1 }, db));
    const blocked = newPhone();
    await run('requestOtp', { body: { mobileNumber: blocked }, app: limited, expected: 429 });
    expect(await db.otpChallenge.count({ where: { mobileNumber: blocked } })).toBe(0);
  });

  it('serializes invitations, preserves family identities, scopes reads, and exposes journey, receipts, reports and monitoring', async () => {
    const admin = await account('Organizer');
    const guardianUser = await account('Guardian');
    const stranger = await account('Stranger');
    const otherUser = await account('Other');
    const key = randomUUID();
    const created = await newTrip(admin, key);
    expect(await newTrip(admin, key)).toEqual(created);
    const tripId = created.trip.id;
    const ids = { tripId };
    expect(await db.trip.count({ where: { createdByUserId: admin.user.id } })).toBe(1);
    expect(await db.tripJoinCode.count({ where: { tripId, revokedAt: null } })).toBe(1);
    expect(await db.templeVisit.count({ where: { tripId } })).toBe(6);
    expect((await db.operationRequest.findUnique({ where: { id: key } }))?.responseData).not.toHaveProperty(
      'invitation',
    );
    await run('createTrip', {
      session: admin,
      key,
      expected: 409,
      body: {
        name: 'Different',
        startPlace: 'Chennai',
        startDate: day,
        endDate: day,
        organizerParticipates: false,
        defaultTargetPaise: '10000',
        childDefaultTargetPaise: '5000',
      },
    });
    await run('createTrip', {
      session: otherUser,
      key,
      expected: 409,
      body: {
        name: 'Arupadai Yatra',
        startPlace: 'Chennai',
        startDate: day,
        endDate: day,
        organizerParticipates: false,
        defaultTargetPaise: '10000',
        childDefaultTargetPaise: '5000',
      },
    });

    const previous = await run('getInvitation', { session: admin, ids });
    const rotateKey = randomUUID();
    const rotated = await run('rotateInvitation', { session: admin, ids, key: rotateKey });
    expect(await run('rotateInvitation', { session: admin, ids, key: rotateKey })).toEqual(rotated);
    expect(rotated.tripCode).not.toBe(previous.tripCode);
    await run('joinTrip', { session: guardianUser, body: { code: previous.tripCode }, expected: 404 });
    expect(await run('joinTrip', { session: guardianUser, body: { code: rotated.tripCode } })).toMatchObject({
      outcome: 'CHOICE_REQUIRED',
    });
    expect(await db.tripMember.count({ where: { tripId, userId: guardianUser.user.id } })).toBe(0);

    const guardian = await run('addMember', {
      session: admin,
      ids,
      body: {
        participantType: 'ADULT',
        name: 'Saravanan',
        contactPhone: guardianUser.user.mobileNumber,
      },
    });
    const child = await run('addMember', {
      session: admin,
      ids,
      body: {
        participantType: 'CHILD',
        name: 'Kavin',
        guardianMemberId: guardian.id,
      },
    });
    expect(child).toMatchObject({ userId: null, expenseWeight: 1, targetPaise: '5000' });
    expect(await db.tripMember.findUnique({ where: { id: child.id } })).toMatchObject({ contactPhone: null });
    await run('addMember', {
      session: admin,
      ids,
      expected: 409,
      body: {
        participantType: 'ADULT',
        name: 'Duplicate',
        contactPhone: guardianUser.user.mobileNumber,
      },
    });
    for (const [invalidGuardian, status] of [
      [child.id, 422],
      [created.membership.id, 422],
      [randomUUID(), 404],
    ] as const) {
      await run('addMember', {
        session: admin,
        ids,
        expected: status,
        body: {
          participantType: 'CHILD',
          name: 'Invalid',
          guardianMemberId: invalidGuardian,
        },
      });
    }
    await run('removeMember', {
      session: admin,
      ids: { tripId, memberId: guardian.id },
      expected: 409,
      body: { expectedVersion: guardian.version, reason: 'Roster correction' },
    });
    const entryBody = {
      memberId: child.id,
      paidByMemberId: guardian.id,
      amountPaise: '5000',
      paidOn: day,
      method: 'UPI',
    };
    const collectionKey = randomUUID();
    const entry = await run('createCollection', { session: admin, ids, key: collectionKey, body: entryBody });
    expect(
      await run('createCollection', { session: admin, ids, key: collectionKey, body: entryBody }),
    ).toEqual(entry);
    expect(await db.collection.count({ where: { tripId } })).toBe(1);
    const changed = await run('editCollection', {
      session: admin,
      ids: { tripId, collectionId: entry.id },
      body: { expectedVersion: entry.version, reference: 'child contribution' },
    });
    await run('editCollection', {
      session: admin,
      ids: { tripId, collectionId: entry.id },
      expected: 409,
      body: { expectedVersion: entry.version, amountPaise: '1' },
    });
    expect(await db.collection.findUnique({ where: { id: entry.id } })).toMatchObject({
      amountPaise: 5000n,
      version: changed.version,
    });
    const joined = await run('joinTrip', { session: guardianUser, body: { code: rotated.tripCode } });
    expect(joined).toMatchObject({
      outcome: 'LINKED',
      membership: { id: guardian.id, name: 'Saravanan', targetPaise: '10000' },
    });
    expect(await run('joinTrip', { session: guardianUser, body: { code: rotated.tripCode } })).toMatchObject({
      outcome: 'ALREADY_MEMBER',
    });
    const family = await run('myFamily', { session: guardianUser, ids });
    expect(family[0]).not.toHaveProperty('contactPhone');
    expect(family[0].member).not.toHaveProperty('contactPhone');
    expect(family).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ member: expect.objectContaining({ id: child.id }), paidPaise: '5000' }),
      ]),
    );
    const update = await run('updateTrip', {
      session: admin,
      ids,
      body: {
        expectedVersion: created.trip.version,
        defaultTargetPaise: '11000',
        childDefaultTargetPaise: '5500',
      },
    });
    expect(update).toMatchObject({ defaultTargetPaise: '11000', childDefaultTargetPaise: '5500' });
    const fresh = await run('addMember', {
      session: admin,
      ids,
      body: { participantType: 'ADULT', name: 'Meena' },
    });
    expect(fresh.targetPaise).toBe('11000');
    const roster = await run('listMembers', { session: admin, ids, query: { limit: '2' } });
    expect(roster.items).toHaveLength(2);
    const next = await run('listMembers', {
      session: admin,
      ids,
      query: { limit: '2', cursor: roster.nextCursor },
    });
    expect(next.items.map((row: { member: { id: string } }) => row.member.id)).not.toContain(
      roster.items[0].member.id,
    );
    expect([...roster.items, ...next.items]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          member: expect.objectContaining({ id: guardian.id }),
          contactPhone: guardianUser.user.mobileNumber,
        }),
      ]),
    );

    const claim = await run('issueLinkCode', {
      session: admin,
      ids: { tripId, memberId: fresh.id },
      body: { intendedMobileNumber: otherUser.user.mobileNumber },
    });
    await run('linkMember', { session: stranger, ids, body: { linkCode: claim.linkCode }, expected: 404 });
    await run('linkMember', {
      session: otherUser,
      ids: { tripId: randomUUID() },
      body: { linkCode: claim.linkCode },
      expected: 404,
    });
    expect(
      await run('linkMember', { session: otherUser, ids, body: { linkCode: claim.linkCode } }),
    ).toMatchObject({ id: fresh.id });
    await run('linkMember', { session: otherUser, ids, body: { linkCode: claim.linkCode }, expected: 404 });
    expect((await run('listCollections', { session: otherUser, ids })).items).toEqual([]);
    expect((await run('listCollections', { session: guardianUser, ids })).items).toEqual([changed]);
    await run('listMembers', { session: guardianUser, ids, expected: 403 });
    await run('getTrip', { session: stranger, ids, expected: 404 });
    expect((await run('myTrips', { session: guardianUser })).items).toHaveLength(1);
    expect((await run('getTrip', { session: guardianUser, ids })).id).toBe(tripId);

    const categories = await run('listCategories', { session: admin });
    const categoryId = categories.find((row: { isVehicleExpense: boolean }) => row.isVehicleExpense).id;
    const expenseBody = {
      categoryId,
      title: 'Fuel',
      place: 'Chennai',
      amountPaise: '4000',
      expenseAt: at,
      fundingSource: 'GROUP_FUNDS',
      method: 'UPI',
    };
    await run('createExpense', { session: guardianUser, ids, body: expenseBody, expected: 403 });
    const expense = await run('createExpense', { session: admin, ids, body: expenseBody });
    const expenseIds = { tripId, expenseId: expense.id };
    const editedExpense = await run('editExpense', {
      session: admin,
      ids: expenseIds,
      body: { expectedVersion: expense.version, amountPaise: '4500' },
    });
    await run('voidCollection', {
      session: admin,
      ids: { tripId, collectionId: entry.id },
      expected: 409,
      body: { expectedVersion: changed.version, reason: 'Would make cash negative' },
    });
    expect(await db.collection.findUnique({ where: { id: entry.id } })).toMatchObject({ voidedAt: null });
    const uploadKey = randomUUID();
    const contents = Buffer.from('%PDF-1.7\nfixture\n%%EOF');
    const upload = (content: Buffer, key = uploadKey) =>
      call('uploadReceipt', { session: admin, ids: expenseIds, key }).attach('file', content, {
        filename: 'Receipt.pdf',
        contentType: 'application/pdf',
      });
    validate('uploadReceipt', 422, await upload(Buffer.from('invalid')));
    validate('uploadReceipt', 400, await upload(Buffer.alloc(5 * 1024 * 1024 + 2)));
    expect(await readdir(dir)).toHaveLength(0);
    const receipt = validate('uploadReceipt', 201, await upload(contents));
    expect(validate('uploadReceipt', 201, await upload(contents))).toEqual(receipt);
    expect(await run('listReceipts', { session: guardianUser, ids: expenseIds })).toEqual([receipt]);
    const receiptIds = { ...expenseIds, receiptId: receipt.id };
    await run('downloadReceipt', { session: stranger, ids: receiptIds, expected: 404 });
    const signed = new URL((await run('downloadReceipt', { session: guardianUser, ids: receiptIds })).url);
    const url = signed.pathname + signed.search;
    expect((await client.get(url)).status).toBe(200);
    expect((await client.get(signed.pathname + '?expires=1234567890&signature=bad')).status).toBe(404);
    await run('removeReceipt', { session: admin, ids: receiptIds, body: { reason: 'Incorrect document' } });
    expect((await client.get(url)).status).toBe(404);
    expect(await cleanRemovedReceipts(db, new LocalStorage(env))).toMatchObject({ failed: 0 });
    expect(await readdir(dir)).toHaveLength(0);

    const visits = await run('listVisits', { session: guardianUser, ids });
    expect(visits).toHaveLength(6);
    const visitIds = { tripId, visitId: visits[0].id };
    await run('updateVisit', {
      session: admin,
      ids: visitIds,
      expected: 422,
      body: { expectedVersion: 1, status: 'COMPLETED' },
    });
    await run('updateVisit', {
      session: admin,
      ids: visitIds,
      body: { expectedVersion: 1, status: 'COMPLETED', visitAt: at },
    });
    const stop = await run('createStop', {
      session: admin,
      ids,
      body: { place: 'Chennai', stopType: 'JOURNEY_STARTED', stoppedAt: at },
    });
    await run('editStop', {
      session: admin,
      ids: { tripId, stopId: stop.id },
      body: { expectedVersion: stop.version, notes: 'Departed' },
    });
    expect((await run('listStops', { session: guardianUser, ids })).items).toHaveLength(1);
    const summary = await run('tripSummary', { session: guardianUser, ids });
    expect(summary).toMatchObject({
      completedTemples: 1,
      collectedPaise: '5000',
      expensePaise: '4500',
      cashPaise: '500',
    });
    expect(await run('financialReport', { session: admin, ids })).toMatchObject({
      vehicleExpensePaise: '4500',
    });
    const audit = await run('listAudit', { session: admin, ids });
    expect(audit.items.some((row: object) => Object.hasOwn(row, 'beforeData'))).toBe(false);
    expect((await run('listExpenses', { session: guardianUser, ids })).items).toEqual([editedExpense]);
    await run('voidExpense', {
      session: admin,
      ids: expenseIds,
      body: { expectedVersion: editedExpense.version, reason: 'Incorrect expense' },
    });
    await run('voidCollection', {
      session: admin,
      ids: { tripId, collectionId: entry.id },
      body: { expectedVersion: changed.version, reason: 'Incorrect allocation' },
    });
    const edited = await run('editMember', {
      session: admin,
      ids: { tripId, memberId: fresh.id },
      body: { expectedVersion: fresh.version + 1, name: 'Meena K' },
    });
    await run('removeMember', {
      session: admin,
      ids: { tripId, memberId: fresh.id },
      body: { expectedVersion: edited.version, reason: 'Member withdrew' },
    });
    await run('joinTrip', {
      session: otherUser,
      body: { code: rotated.tripCode, confirmNew: true },
      expected: 409,
    });

    expect(await db.temple.count()).toBe(6);
    expect(await run('listTemples')).toHaveLength(6);
    validate('health', 200, await call('health'));
    validate('ready', 200, await call('ready'));
    expect((await client.get('/openapi.json')).body.openapi).toBe('3.0.3');
    expect((await client.get('/api-docs/')).text).toContain('swagger-ui');
    expect((await client.get('/api-docs/swagger-ui-init.js')).status).toBe(200);
    const production = request(
      createApp(
        { ...env, NODE_ENV: 'production', SMS_PROVIDER: 'external', RECEIPT_STORAGE: 'external' },
        db,
        {
          sms: {
            kind: 'external',
            async send() {
              throw new Error('not used');
            },
          },
          storage: {
            kind: 'external',
            async put() {},
            async delete() {},
            async signDownload() {
              throw new Error('not used');
            },
          },
        },
      ),
    );
    expect((await production.get('/api-docs/')).status).toBe(404);
    expect((await production.get('/openapi.json')).status).toBe(404);
  }, 45_000);

  async function fundedFamily(lastPaid = '10000', personal = false) {
    const admin = await account('Settlement admin');
    const created = await newTrip(admin);
    const tripId = created.trip.id;
    const ids = { tripId };
    const members = [];
    for (const name of ['Saravanan', 'Meena', 'Senthil']) {
      members.push(await run('addMember', { session: admin, ids, body: { participantType: 'ADULT', name } }));
    }
    const [parent, secondAdult, lastAdult] = members;
    const child = await run('addMember', {
      session: admin,
      ids,
      body: {
        participantType: 'CHILD',
        name: 'Kavin',
        guardianMemberId: parent.id,
      },
    });
    for (const [memberId, amountPaise, paidByMemberId] of [
      [parent.id, '10000', parent.id],
      [secondAdult.id, '10000', secondAdult.id],
      [child.id, '5000', parent.id],
      [lastAdult.id, lastPaid, lastAdult.id],
    ]) {
      await run('createCollection', {
        session: admin,
        ids,
        body: { memberId, amountPaise, paidByMemberId, method: 'CASH', paidOn: day },
      });
    }
    const categories = await run('listCategories', { session: admin });
    const expenseBody = {
      categoryId: categories[0].id,
      title: 'Group travel',
      place: 'Chennai',
      amountPaise: personal ? '23000' : '28000',
      expenseAt: at,
      fundingSource: 'GROUP_FUNDS',
      method: 'CASH',
    };
    const expense = await run('createExpense', { session: admin, ids, body: expenseBody });
    if (personal) {
      await run('createExpense', {
        session: admin,
        ids,
        body: {
          ...expenseBody,
          fundingSource: 'MEMBER_FUNDS',
          amountPaise: '5000',
          payerMemberId: parent.id,
        },
      });
    }
    return { admin, ids, tripId, parent, secondAdult, lastAdult, child, expense, expenseBody, created };
  }

  const movement = (counterpartyMemberId: string, amountPaise: string, direction = 'REFUND_PAID') => ({
    counterpartyMemberId,
    amountPaise,
    direction,
    method: 'UPI',
    paidAt: at,
  });

  type SettlementItem = { id: string; line: { memberId: string; netPaise: string; sharePaise: string } };
  function lineFor(settlement: { items: SettlementItem[] }, member: { id: string }) {
    return settlement.items.find((item) => item.line.memberId === member.id)!;
  }

  it('runs fixture A through concurrent finalization, partial guardian refunds, and closure', async () => {
    const { admin, ids, tripId, parent, secondAdult, lastAdult, child, created, expense } =
      await fundedFamily();
    const guardian = await account('Guardian for settlement');
    const grant = await run('issueLinkCode', {
      session: admin,
      ids: { tripId, memberId: parent.id },
      body: { intendedMobileNumber: guardian.user.mobileNumber },
    });
    await run('linkMember', { session: guardian, ids, body: { linkCode: grant.linkCode } });
    const preview = await run('previewSettlement', { session: admin, ids });
    expect(preview).toMatchObject({
      totalCollectedPaise: '35000',
      totalExpensePaise: '28000',
      totalExpenseWeight: 7,
      participantCount: 4,
      totalRefundPaise: '7000',
      totalDuePaise: '0',
      cashBeforePaise: '7000',
    });
    await run('finalizeSettlement', {
      session: admin,
      ids,
      expected: 409,
      body: { expectedFinanceRevision: '0' },
    });
    expect(await db.settlementRun.count({ where: { tripId } })).toBe(0);

    const finalizeBody = { expectedFinanceRevision: preview.financeRevision };
    const key = randomUUID();
    const finalizations = await Promise.all([
      call('finalizeSettlement', { session: admin, ids, key, body: finalizeBody }),
      call('finalizeSettlement', { session: admin, ids, key, body: finalizeBody, app: second }),
    ]);
    const final = validate('finalizeSettlement', 201, finalizations[0]);
    expect(validate('finalizeSettlement', 201, finalizations[1])).toEqual(final);
    expect(await db.settlementRun.count({ where: { tripId } })).toBe(1);
    expect(await db.settlement.count({ where: { tripId } })).toBe(4);
    expect(final.tripStatus).toBe('LOCKED');
    expect(lineFor(final, parent).line).toMatchObject({ sharePaise: '8000', netPaise: '2000' });
    expect(lineFor(final, child).line).toMatchObject({ sharePaise: '4000', netPaise: '1000' });
    expect((await run('getSettlement', { session: guardian, ids })).items).toHaveLength(2);
    await run('editExpense', {
      session: admin,
      ids: { ...ids, expenseId: expense.id },
      body: { expectedVersion: expense.version, amountPaise: '1' },
      expected: 409,
    });
    await run('addMember', {
      session: admin,
      ids,
      body: { name: 'Late', participantType: 'ADULT' },
      expected: 409,
    });
    const late = await account('Late');
    await run('joinTrip', {
      session: late,
      body: { code: created.invitation.tripCode, confirmNew: true },
      expected: 409,
    });
    const childIds = { tripId, settlementId: lineFor(final, child).id };
    const parentIds = { tripId, settlementId: lineFor(final, parent).id };
    await run('recordMovement', {
      session: guardian,
      ids: parentIds,
      body: movement(parent.id, '500'),
      expected: 403,
    });
    await run('recordMovement', {
      session: admin,
      ids: childIds,
      body: movement(secondAdult.id, '500'),
      expected: 422,
    });
    await run('recordMovement', {
      session: admin,
      ids: childIds,
      body: movement(parent.id, '500', 'DUE_RECEIVED'),
      expected: 422,
    });
    await run('recordMovement', {
      session: admin,
      ids: childIds,
      body: movement(parent.id, '1001'),
      expected: 409,
    });
    await run('closeTrip', { session: admin, ids, expected: 409 });

    await run('recordMovement', { session: admin, ids: parentIds, body: movement(parent.id, '2000') });
    const partial = await run('recordMovement', {
      session: admin,
      ids: childIds,
      body: movement(parent.id, '500'),
    });
    const mid = await run('getSettlement', { session: admin, ids });
    expect(mid).toMatchObject({ cashRemainingPaise: '4500', refundPaidPaise: '2500' });
    expect(lineFor(mid, child)).toMatchObject({ status: 'PARTIALLY_RETURNED', outstandingPaise: '500' });
    expect(await db.settlementTransaction.findUnique({ where: { id: partial.id } })).toMatchObject({
      counterpartyMemberId: parent.id,
    });
    await run('voidMovement', {
      session: admin,
      ids: { tripId, transactionId: partial.id },
      body: { reason: 'Corrected bookkeeping' },
    });
    expect(lineFor(await run('getSettlement', { session: admin, ids }), child)).toMatchObject({
      status: 'NOT_RETURNED',
    });

    const races = await Promise.all([
      call('recordMovement', { session: admin, ids: childIds, body: movement(parent.id, '600') }),
      call('recordMovement', {
        session: admin,
        ids: childIds,
        body: movement(parent.id, '600'),
        app: second,
      }),
    ]);
    validate(
      'recordMovement',
      201,
      races.find((row) => row.status === 201)!,
    );
    validate(
      'recordMovement',
      409,
      races.find((row) => row.status === 409)!,
    );
    await run('recordMovement', { session: admin, ids: childIds, body: movement(child.id, '400') });
    for (const adult of [secondAdult, lastAdult]) {
      await run('recordMovement', {
        session: admin,
        ids: { tripId, settlementId: lineFor(final, adult).id },
        body: movement(adult.id, '2000'),
      });
    }
    expect(await run('closeTrip', { session: admin, ids })).toMatchObject({ status: 'CLOSED' });
    expect(await run('getSettlement', { session: admin, ids })).toMatchObject({
      tripStatus: 'CLOSED',
      cashRemainingPaise: '0',
      refundPendingPaise: '0',
      refundPaidPaise: '7000',
    });
    expect(await run('tripSummary', { session: admin, ids })).toMatchObject({
      settlement: { refundPaidPaise: '7000' },
    });
    await run('voidMovement', {
      session: admin,
      ids: { tripId, transactionId: partial.id },
      body: { reason: 'No further changes' },
      expected: 409,
    });
    expect(await db.settlementTransaction.count({ where: { tripId } })).toBe(6);
    expect(
      await db.auditLog.count({ where: { tripId, action: 'VOID', entityType: 'SettlementTransaction' } }),
    ).toBe(1);
  }, 45_000);

  it('runs fixture B and prohibits spending dues before receipt or voiding cash already refunded', async () => {
    const { admin, ids, tripId, parent, secondAdult, lastAdult, child } = await fundedFamily('5000');
    const summary = await run('tripSummary', { session: admin, ids });
    expect(summary).toMatchObject({ pendingContributionPaise: '5000', cashPaise: '2000' });
    const preview = await run('previewSettlement', { session: admin, ids });
    expect(preview).toMatchObject({
      cashBeforePaise: '2000',
      totalRefundPaise: '5000',
      totalDuePaise: '3000',
    });
    const final = await run('finalizeSettlement', {
      session: admin,
      ids,
      body: { expectedFinanceRevision: preview.financeRevision },
    });
    const refund = (member: { id: string }, amountPaise: string, expected = 201) =>
      run('recordMovement', {
        session: admin,
        ids: { tripId, settlementId: lineFor(final, member).id },
        body: movement(member.id === child.id ? parent.id : member.id, amountPaise),
        expected,
      });
    await refund(parent, '2000');
    await refund(secondAdult, '2000', 409);
    const due = await run('recordMovement', {
      session: admin,
      ids: { tripId, settlementId: lineFor(final, lastAdult).id },
      body: movement(lastAdult.id, '3000', 'DUE_RECEIVED'),
    });
    await refund(secondAdult, '2000');
    await run('voidMovement', {
      session: admin,
      ids: { tripId, transactionId: due.id },
      expected: 409,
      body: { reason: 'Would make cash negative' },
    });
    expect(await db.settlementTransaction.findUnique({ where: { id: due.id } })).toMatchObject({
      voidedAt: null,
    });
    await refund(child, '1000');
    expect(await run('closeTrip', { session: admin, ids })).toMatchObject({ status: 'CLOSED' });
  }, 30_000);

  it('runs fixture C, rejects invalid payer references, and serializes finalization against an expense edit', async () => {
    const { admin, ids, tripId, parent, expense, expenseBody, created } = await fundedFamily('10000', true);
    for (const [body, expected] of [
      [{ fundingSource: 'MEMBER_FUNDS', payerMemberId: null }, 422],
      [{ fundingSource: 'MEMBER_FUNDS', payerMemberId: randomUUID() }, 404],
      [{ fundingSource: 'MEMBER_FUNDS', payerMemberId: created.membership.id }, 422],
      [{ fundingSource: 'GROUP_FUNDS', payerMemberId: parent.id }, 422],
    ] as const) {
      await run('createExpense', {
        session: admin,
        ids,
        body: { ...expenseBody, ...body, amountPaise: '1' },
        expected,
      });
    }
    expect(await db.expense.count({ where: { tripId } })).toBe(2);
    const preview = await run('previewSettlement', { session: admin, ids });
    expect(preview).toMatchObject({
      totalExpensePaise: '28000',
      groupExpensePaise: '23000',
      cashBeforePaise: '12000',
      totalRefundPaise: '12000',
    });
    expect(preview.lines).toContainEqual(
      expect.objectContaining({ memberId: parent.id, personalExpensePaise: '5000', netPaise: '7000' }),
    );
    const [edit, finalized] = await Promise.all([
      call('editExpense', {
        session: admin,
        ids: { tripId, expenseId: expense.id },
        body: { expectedVersion: expense.version, amountPaise: '22999' },
      }),
      call('finalizeSettlement', {
        session: admin,
        ids,
        body: { expectedFinanceRevision: preview.financeRevision },
        app: second,
      }),
    ]);
    expect([edit.status, finalized.status]).toEqual(edit.status === 200 ? [200, 409] : [409, 201]);
    const stored = await db.settlementRun.findUnique({ where: { tripId } });
    if (edit.status === 200) expect(stored).toBeNull();
    else expect(stored).toMatchObject({ totalExpensePaise: 28000n });
  }, 30_000);

  it('handles large paise and rejects aggregate overflow without persisting changes', async () => {
    const admin = await account('BigInt organizer');
    const created = await newTrip(admin);
    const ids = { tripId: created.trip.id };
    const member = await run('addMember', {
      session: admin,
      ids,
      body: { name: 'Adult', participantType: 'ADULT' },
    });
    const body = { memberId: member.id, amountPaise: MAX_PAISE.toString(), method: 'CASH', paidOn: day };
    await run('createCollection', { session: admin, ids, body });
    await run('createCollection', {
      session: admin,
      ids,
      body: { ...body, amountPaise: '1' },
      expected: 422,
    });
    await run('createCollection', {
      session: admin,
      ids,
      body: { ...body, amountPaise: (MAX_PAISE + 1n).toString() },
      expected: 422,
    });
    expect(await db.collection.count({ where: ids })).toBe(1);
    expect(await run('previewSettlement', { session: admin, ids })).toMatchObject({
      totalRefundPaise: MAX_PAISE.toString(),
    });
  });

  it('rejects missing auth on every protected operation and guards cross-trip resources and expired invitations', async () => {
    for (const [name, entry] of apiOperations) {
      if (entry.spec.security.length) await run(name, { expected: 401 });
    }

    const admin = await account('Scope organizer');
    const joiner = await account('Scope devotee');
    const firstTrip = await newTrip(admin);
    const secondTrip = await newTrip(admin);
    const ids = { tripId: firstTrip.trip.id };
    const foreignAdult = await run('addMember', {
      session: admin,
      ids: { tripId: secondTrip.trip.id },
      body: { name: 'Other trip adult', participantType: 'ADULT' },
    });
    await run('addMember', {
      session: admin,
      ids,
      expected: 404,
      body: { name: 'Cross-trip child', participantType: 'CHILD', guardianMemberId: foreignAdult.id },
    });
    await run('createCollection', {
      session: admin,
      ids,
      expected: 404,
      body: { memberId: foreignAdult.id, amountPaise: '1', method: 'CASH', paidOn: day },
    });
    expect(await db.collection.count({ where: ids })).toBe(0);

    const joined = await run('joinTrip', {
      session: joiner,
      body: { code: firstTrip.invitation.tripCode, confirmNew: true },
    });
    expect(joined).toMatchObject({ outcome: 'JOINED', membership: { participantType: 'ADULT' } });
    expect(await db.tripMember.count({ where: { ...ids, userId: joiner.user.id } })).toBe(1);
    await db.tripJoinCode.update({
      where: { code: secondTrip.invitation.tripCode },
      data: { createdAt: new Date(Date.now() - 30_000), expiresAt: new Date(Date.now() - 10_000) },
    });
    await run('joinTrip', {
      session: joiner,
      body: { code: secondTrip.invitation.tripCode, confirmNew: true },
      expected: 404,
    });
    await run('joinTrip', { session: joiner, body: { code: 'VELUNKNOWN', confirmNew: true }, expected: 404 });
    const removed = await run('removeMember', {
      session: admin,
      ids: { ...ids, memberId: joined.membership.id },
      body: { expectedVersion: joined.membership.version, reason: 'Devotee withdrew' },
    });
    await run('addMember', {
      session: admin,
      ids,
      expected: 404,
      body: { name: 'Removed guardian', participantType: 'CHILD', guardianMemberId: removed.id },
    });
    const manual = await run('addMember', {
      session: admin,
      ids: { tripId: secondTrip.trip.id },
      body: { name: 'Unclaimed', participantType: 'ADULT' },
    });
    const claim = await run('issueLinkCode', {
      session: admin,
      ids: { tripId: secondTrip.trip.id, memberId: manual.id },
      body: { intendedMobileNumber: joiner.user.mobileNumber },
    });
    await db.accountToken.updateMany({
      where: { memberId: manual.id },
      data: {
        createdAt: new Date(Date.now() - 700_000),
        expiresAt: new Date(Date.now() - 100_000),
      },
    });
    await run('linkMember', {
      session: joiner,
      ids: { tripId: secondTrip.trip.id },
      body: { linkCode: claim.linkCode },
      expected: 404,
    });
    expect(await db.tripMember.findUnique({ where: { id: manual.id } })).toMatchObject({ userId: null });

    await db.user.update({ where: { id: joiner.user.id }, data: { status: 'DISABLED' } });
    await run('getMe', { session: joiner, expected: 401 });
  }, 30_000);

  it('rolls back trip creation when seed data is unavailable and enforces SQL shape constraints', async () => {
    const admin = await account('Migration test');
    const temple = await db.temple.findFirstOrThrow({ orderBy: { sortOrder: 'desc' } });
    await db.temple.update({ where: { id: temple.id }, data: { isActive: false } });
    try {
      await run('createTrip', {
        session: admin,
        expected: 503,
        body: {
          name: 'Missing temple',
          startPlace: 'Chennai',
          startDate: day,
          endDate: day,
          organizerParticipates: true,
          defaultTargetPaise: '10000',
          childDefaultTargetPaise: '5000',
        },
      });
      expect(await db.trip.count({ where: { createdByUserId: admin.user.id } })).toBe(0);
    } finally {
      await db.temple.update({ where: { id: temple.id }, data: { isActive: true } });
    }
    const created = await newTrip(admin);
    await expect(
      db.tripMember.update({ where: { id: created.membership.id }, data: { expenseWeight: 2 } }),
    ).rejects.toThrow();
    expect(await db.tripMember.findUnique({ where: { id: created.membership.id } })).toMatchObject({
      expenseWeight: 0,
    });
    await expect(
      db.tripJoinCode.create({
        data: { tripId: created.trip.id, code: 'VELSQLTEST', createdByUserId: admin.user.id },
      }),
    ).rejects.toThrow();
    expect(await db.tripJoinCode.count({ where: { tripId: created.trip.id, revokedAt: null } })).toBe(1);
  });

  it('exercises every documented operation with a validated successful response', () => {
    expect([...apiOperations.keys()].filter((operation) => !responses.has(operation))).toEqual([]);
  });
});
