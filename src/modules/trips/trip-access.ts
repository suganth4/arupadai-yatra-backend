import type { Env } from '../../config/env.ts';
import type { Prisma, TripStatus } from '../../generated/prisma/client.ts';
import { AppError, conflict, requireValue } from '../../utils/appError.ts';
import { lockKey, snapshot, transaction, type Db, type PrismaClient } from '../../utils/db.ts';
import { canonical, digest } from '../../utils/security.ts';
import { jsonValue } from '../../utils/sendSuccess.ts';
import type { Actor, AuthService } from '../auth/auth.service.ts';
import { lockTrip, memberSelect, tripSelect } from './trip.repository.ts';

export type TripRecord = Prisma.TripGetPayload<{ select: typeof tripSelect }>;
export type MemberRecord = Prisma.TripMemberGetPayload<{ select: typeof memberSelect }>;
export type TripContext = { db: Db; actor: Actor; trip: TripRecord };
export type MemberContext = TripContext & { member: MemberRecord };
type Replay = {
  encode: (data: unknown) => unknown;
  decode: (db: Db, data: Prisma.JsonValue) => Promise<unknown>;
};

export type Operation = { name: string; key?: string; input: unknown; status: number };

export class TripAccess {
  constructor(
    readonly db: PrismaClient,
    private readonly auth: AuthService,
    private readonly env: Env,
  ) {}

  async member(db: Db, tripId: string, userId: string, admin: boolean) {
    const member = requireValue(
      await db.tripMember.findFirst({
        where: { tripId, userId, status: 'ACTIVE' },
        select: memberSelect,
      }),
      'Trip not found',
    );
    if (admin && member.role !== 'ADMIN')
      throw new AppError(403, 'FORBIDDEN', 'An administrator is required');
    return member;
  }

  read<T>(actor: Actor, tripId: string, admin: boolean, work: (ctx: MemberContext) => Promise<T>) {
    return snapshot(this.db, async (db) => {
      const current = await this.auth.confirmActor(db, actor);
      const member = await this.member(db, tripId, current.id, admin);
      const trip = requireValue(await db.trip.findUnique({ where: { id: tripId }, select: tripSelect }));
      return work({ db, actor: current, trip, member });
    });
  }

  write<T>(
    actor: Actor,
    tripId: string,
    operation: Operation,
    work: (ctx: MemberContext) => Promise<T>,
    options: { status?: TripStatus; replay?: Replay } = {},
  ) {
    return this.perform(
      actor,
      tripId,
      operation,
      async (db, current) => {
        const trip = await lockTrip(db, tripId);
        current = await this.auth.confirmActor(db, current);
        const member = await this.member(db, tripId, current.id, true);
        return async () => {
          checkStatus(trip, options.status ?? 'ACTIVE');
          return work({ db, trip, actor: current, member });
        };
      },
      options.replay,
    );
  }

  perform<T>(
    actor: Actor,
    tripId: string | null,
    operation: Operation,
    prepare: (db: Db, actor: Actor) => Promise<() => Promise<T>>,
    replay?: Replay,
  ): Promise<T | unknown> {
    return transaction(this.db, async (db) => {
      if (operation.key) await lockKey(db, 'operation', operation.key);
      const current = await this.auth.confirmActor(db, actor);
      const previous = operation.key
        ? await db.operationRequest.findUnique({ where: { id: operation.key } })
        : null;
      const requestHash = operation.key
        ? digest(this.env.TOKEN_HMAC_SECRET, 'operation', canonical(operation.input))
        : '';
      if (
        previous &&
        (previous.userId !== current.id ||
          previous.tripId !== tripId ||
          previous.operationType !== operation.name ||
          previous.requestHash !== requestHash)
      ) {
        conflict('Idempotency key was used for a different request', 'IDEMPOTENCY_MISMATCH');
      }
      const work = await prepare(db, current);
      if (previous) {
        if (previous.expiresAt <= new Date()) conflict('Idempotency key has expired', 'IDEMPOTENCY_EXPIRED');
        return replay ? replay.decode(db, previous.responseData) : previous.responseData;
      }
      const result = await work();
      if (operation.key) {
        const now = new Date();
        await db.operationRequest.create({
          data: {
            id: operation.key,
            userId: current.id,
            tripId,
            operationType: operation.name,
            requestHash,
            responseStatus: operation.status,
            responseData: JSON.parse(jsonValue(replay ? replay.encode(result) : result)),
            createdAt: now,
            expiresAt: new Date(now.getTime() + 30 * 86_400_000),
          },
        });
      }
      return result;
    });
  }
}

export function checkStatus(trip: TripRecord, required: TripStatus) {
  if (trip.status !== required)
    conflict(`Trip must be ${required.toLowerCase()} for this operation`, 'TRIP_STATUS');
}
