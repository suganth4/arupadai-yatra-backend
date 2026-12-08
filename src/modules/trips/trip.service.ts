import { randomInt } from 'node:crypto';
import type { z } from 'zod';
import type { Env } from '../../config/env.ts';
import { AppError, conflict, invalid, requireValue } from '../../utils/appError.ts';
import { page, pagination, type Db } from '../../utils/db.ts';
import { opaqueToken } from '../../utils/security.ts';
import { checkVersion, moneyBound, type pageQuery } from '../../utils/validation.ts';
import type { Actor, AuthService } from '../auth/auth.service.ts';
import {
  audit,
  familyFilter,
  financeChanged,
  invitationDto,
  lockTrip,
  memberSelect,
  tripDto,
  tripSelect,
} from './trip.repository.ts';
import {
  checkStatus,
  type MemberRecord,
  type Operation,
  type TripAccess,
  type TripContext,
} from './trip-access.ts';
import type {
  addMemberBody,
  createTripBody,
  editMemberBody,
  editTripBody,
  joinTripBody,
} from './trip.schemas.ts';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  return 'VEL' + Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

async function retryCode<T>(work: () => Promise<T>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const { code, meta } = error as { code?: string; meta?: unknown };
      if (code !== 'P2002' || !JSON.stringify(meta).includes('"code"') || attempt === 4) throw error;
    }
  }
}

async function saveInvite(db: Db, tripId: string, actorId: string) {
  return db.tripJoinCode.create({ data: { tripId, createdByUserId: actorId, code: newCode() } });
}

function datesValid(start: Date, end: Date) {
  if (end < start) invalid('End date must be on or after the start date');
}

export async function memberBalances(db: Db, tripId: string, members: MemberRecord[]) {
  if (!members.length) return [];
  const sums = await db.collection.groupBy({
    by: ['memberId'],
    where: { tripId, memberId: { in: members.map((row) => row.id) }, voidedAt: null },
    _sum: { amountPaise: true },
  });
  const paid = new Map(sums.map((row) => [row.memberId, row._sum.amountPaise ?? 0n]));
  return members.map((member) => {
    const paidPaise = paid.get(member.id) ?? 0n;
    return {
      member,
      paidPaise,
      pendingPaise: member.targetPaise > paidPaise ? member.targetPaise - paidPaise : 0n,
    };
  });
}

export class TripService {
  constructor(
    private readonly access: TripAccess,
    private readonly env: Env,
    private readonly auth: AuthService,
  ) {}

  private invite(code: Awaited<ReturnType<typeof saveInvite>>) {
    return invitationDto(code, this.env.INVITE_WEB_ORIGIN);
  }

  create(actor: Actor, op: Operation, input: z.infer<typeof createTripBody>) {
    const { organizerParticipates, ...settings } = input;
    datesValid(settings.startDate, settings.endDate);
    return retryCode(() =>
      this.access.perform(
        actor,
        null,
        op,
        async (db, current) => async () => {
          const temples = await db.temple.findMany({
            where: { isActive: true },
            orderBy: { sortOrder: 'asc' },
            take: 6,
            select: { id: true },
          });
          if (temples.length !== 6)
            throw new AppError(503, 'MASTER_DATA_UNAVAILABLE', 'Six active temples must be seeded first');
          const trip = await db.trip.create({
            data: { ...settings, createdByUserId: current.id },
            select: tripSelect,
          });
          const membership = await db.tripMember.create({
            data: {
              tripId: trip.id,
              userId: current.id,
              name: current.displayName,
              contactPhone: current.mobileNumber,
              role: 'ADMIN',
              isParticipant: organizerParticipates,
              expenseWeight: organizerParticipates ? 2 : 0,
              targetPaise: organizerParticipates ? trip.defaultTargetPaise : 0n,
              joinedAt: new Date(),
            },
            select: memberSelect,
          });
          const invite = await saveInvite(db, trip.id, current.id);
          await db.templeVisit.createMany({
            data: temples.map(({ id }) => ({
              tripId: trip.id,
              templeId: id,
              status: 'UPCOMING',
              updatedByUserId: current.id,
            })),
          });
          await audit(db, {
            tripId: trip.id,
            actorUserId: current.id,
            action: 'CREATE',
            entityType: 'Trip',
            entityId: trip.id,
            after: trip,
          });
          return {
            trip: tripDto(trip),
            membership,
            invitation: this.invite(invite),
            invitationId: invite.id,
          };
        },
        {
          encode(data) {
            const { trip, membership, invitationId } = data as {
              trip: { id: string };
              membership: unknown;
              invitationId: string;
            };
            return { trip, membership, invitationId };
          },
          decode: async (db, data) => {
            const { trip, membership, invitationId } = data as {
              trip: { id: string };
              membership: unknown;
              invitationId: string;
            };
            await this.access.member(db, trip.id, actor.id, true);
            const invite = requireValue(await db.tripJoinCode.findUnique({ where: { id: invitationId } }));
            return { trip, membership, invitation: this.invite(invite), invitationId };
          },
        },
      ),
    ).then((data) => {
      const { trip, membership, invitation } = data as {
        trip: unknown;
        membership: unknown;
        invitation: unknown;
      };
      return { trip, membership, invitation };
    });
  }

  async mine(actor: Actor, input: z.infer<typeof pageQuery>) {
    const { where, orderBy, take, limit } = pagination(input);
    const rows = await this.access.db.tripMember.findMany({
      where: { ...where, userId: actor.id, status: 'ACTIVE' },
      orderBy,
      take,
      select: { ...memberSelect, trip: { select: tripSelect } },
    });
    return page(rows, limit, ({ trip, ...membership }) => ({ trip: tripDto(trip), membership }));
  }

  get(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, false, async ({ trip }) => tripDto(trip));
  }

  edit(actor: Actor, tripId: string, op: Operation, input: z.infer<typeof editTripBody>) {
    return this.access.write(actor, tripId, op, async ({ db, trip }) => {
      const { expectedVersion, ...updates } = input;
      checkVersion(trip, expectedVersion);
      datesValid(updates.startDate ?? trip.startDate, updates.endDate ?? trip.endDate);
      const after = await db.trip.update({
        where: { id: tripId },
        data: { ...updates, version: { increment: 1 } },
        select: tripSelect,
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'UPDATE',
        entityType: 'Trip',
        entityId: tripId,
        before: trip,
        after,
      });
      return tripDto(after);
    });
  }

  invitation(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, true, async ({ db }) => {
      const code = requireValue(
        await db.tripJoinCode.findFirst({
          where: { tripId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        }),
        'Active invitation not found',
      );
      return this.invite(code);
    });
  }

  rotate(actor: Actor, tripId: string, op: Operation) {
    return retryCode(() =>
      this.access.write(
        actor,
        tripId,
        op,
        async ({ db }) => {
          await db.tripJoinCode.updateMany({
            where: { tripId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          const invite = await saveInvite(db, tripId, actor.id);
          await audit(db, {
            tripId,
            actorUserId: actor.id,
            action: 'ROTATE',
            entityType: 'TripJoinCode',
            entityId: invite.id,
          });
          return { ...this.invite(invite), invitationId: invite.id };
        },
        {
          replay: {
            encode: (data) => ({ invitationId: (data as { invitationId: string }).invitationId }),
            decode: async (db, data) => {
              const { invitationId } = data as { invitationId: string };
              return {
                ...this.invite(
                  requireValue(await db.tripJoinCode.findUnique({ where: { id: invitationId } })),
                ),
                invitationId,
              };
            },
          },
        },
      ),
    ).then((data) => {
      const { tripId, tripCode, inviteUrl, expiresAt } = data as ReturnType<TripService['invite']>;
      return { tripId, tripCode, inviteUrl, expiresAt };
    });
  }

  async join(actor: Actor, op: Operation, input: z.infer<typeof joinTripBody>, ip: string) {
    await this.auth.throttle(
      'JOIN_CODE',
      { key: `user:${actor.id}`, max: 40 },
      { key: `ip:${ip}`, max: 150 },
    );
    const candidate = requireValue(
      await this.access.db.tripJoinCode.findUnique({ where: { code: input.code } }),
      'Invitation not found',
    );
    const { tripId } = candidate;
    return this.access.perform(actor, tripId, op, async (db, current) => {
      const trip = await lockTrip(db, tripId);
      await this.auth.confirmActor(db, current);
      const invite = await db.tripJoinCode.findUnique({ where: { id: candidate.id } });
      if (!invite || invite.revokedAt || (invite.expiresAt && invite.expiresAt <= new Date()))
        requireValue(null, 'Invitation not found');
      const existing = await db.tripMember.findUnique({
        where: { tripId_userId: { tripId, userId: current.id } },
        select: memberSelect,
      });
      if (existing?.status === 'REMOVED') conflict('This membership was removed');
      return async () => {
        if (existing) return { outcome: 'ALREADY_MEMBER', tripId, membership: existing };
        checkStatus(trip, 'ACTIVE');
        const matches = await db.tripMember.findMany({
          where: { tripId, status: 'ACTIVE', contactPhone: current.mobileNumber },
          take: 2,
        });
        if (
          matches.length > 1 ||
          (matches[0] && (matches[0].userId || matches[0].participantType !== 'ADULT'))
        ) {
          conflict('The verified number matches a conflicting roster record');
        }
        if (!matches.length && !input.confirmNew) return { outcome: 'CHOICE_REQUIRED', tripId };
        const membership = matches[0]
          ? await db.tripMember.update({
              where: { id: matches[0].id },
              data: { userId: current.id, joinedAt: new Date(), version: { increment: 1 } },
              select: memberSelect,
            })
          : await db.tripMember.create({
              data: {
                tripId,
                userId: current.id,
                name: current.displayName,
                contactPhone: current.mobileNumber,
                joinedAt: new Date(),
                targetPaise: trip.defaultTargetPaise,
              },
              select: memberSelect,
            });
        await this.rosterChanged(
          { db, actor: current, trip },
          matches[0] ? 'LINK' : 'JOIN',
          membership,
          matches[0],
        );
        return { outcome: matches[0] ? 'LINKED' : 'JOINED', tripId, membership };
      };
    });
  }

  members(actor: Actor, tripId: string, input: z.infer<typeof pageQuery>) {
    return this.access.read(actor, tripId, true, async ({ db }) => {
      const { where, orderBy, take, limit } = pagination(input);
      const rows = await db.tripMember.findMany({
        where: { ...where, tripId },
        orderBy,
        take,
        select: { ...memberSelect, contactPhone: true },
      });
      const result = page(rows, limit, (row) => row);
      const contacts = new Map<string, string | null>();
      const members = result.items.map(({ contactPhone, ...member }) => {
        contacts.set(member.id, contactPhone);
        return member;
      });
      const balances = await memberBalances(db, tripId, members);
      return {
        nextCursor: result.nextCursor,
        items: balances.map((balance) => ({
          ...balance,
          contactPhone: contacts.get(balance.member.id) ?? null,
        })),
      };
    });
  }

  family(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, false, ({ db, member }) => familyBalances(db, tripId, member.id));
  }

  addMember(actor: Actor, tripId: string, op: Operation, input: z.infer<typeof addMemberBody>) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const { db, trip } = ctx;
      await validateRosterShape(db, tripId, input);
      const child = input.participantType === 'CHILD';
      const row = await db.tripMember.create({
        data: {
          ...input,
          tripId,
          expenseWeight: child ? 1 : 2,
          targetPaise: input.targetPaise ?? (child ? trip.childDefaultTargetPaise : trip.defaultTargetPaise),
        },
        select: memberSelect,
      });
      await this.rosterChanged(ctx, 'CREATE', row);
      return row;
    });
  }

  editMember(
    actor: Actor,
    tripId: string,
    memberId: string,
    op: Operation,
    input: z.infer<typeof editMemberBody>,
  ) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const { db } = ctx;
      const before = await activeMember(db, tripId, memberId);
      const { expectedVersion, ...updates } = input;
      checkVersion(before, expectedVersion);
      const next = { ...before, ...updates };
      if (!next.isParticipant && next.targetPaise !== 0n) invalid('Nonparticipants must have a zero target');
      if (next.participantType !== before.participantType) {
        if (before.userId || before.role === 'ADMIN' || (await hasDependencies(db, tripId, memberId))) {
          conflict('This member cannot change participant type');
        }
      }
      if (next.contactPhone && before.userId) {
        const user = requireValue(
          await db.user.findUnique({ where: { id: before.userId }, select: { mobileNumber: true } }),
        );
        if (next.contactPhone !== user.mobileNumber)
          invalid('Linked members must use their verified phone number');
      }
      await validateRosterShape(db, tripId, next, memberId);
      const row = await db.tripMember.update({
        where: { id: memberId },
        data: {
          ...updates,
          version: { increment: 1 },
          expenseWeight: !before.isParticipant ? 0 : next.participantType === 'CHILD' ? 1 : 2,
        },
        select: memberSelect,
      });
      if (
        before.contactPhone !== rowContact(before, updates) ||
        before.participantType !== row.participantType
      ) {
        await db.accountToken.updateMany({
          where: { memberId, consumedAt: null, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await this.rosterChanged(ctx, 'UPDATE', row, before);
      return row;
    });
  }

  removeMember(
    actor: Actor,
    tripId: string,
    memberId: string,
    op: Operation,
    input: { expectedVersion: number; reason: string },
  ) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const before = await activeMember(ctx.db, tripId, memberId);
      checkVersion(before, input.expectedVersion);
      if (before.role === 'ADMIN' || (await hasDependencies(ctx.db, tripId, memberId)))
        conflict('This member has dependents or active financial records');
      const member = await ctx.db.tripMember.update({
        where: { id: memberId },
        data: { status: 'REMOVED', version: { increment: 1 } },
        select: memberSelect,
      });
      await ctx.db.accountToken.updateMany({
        where: { memberId, consumedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.rosterChanged(ctx, 'REMOVE', member, before, input.reason);
      return member;
    });
  }

  async issueLink(actor: Actor, tripId: string, memberId: string, op: Operation, phone: string) {
    await this.auth.throttle('LINK_MEMBER', { key: `issue:${actor.id}`, max: 60 });
    return this.access.write(actor, tripId, op, async ({ db }) => {
      const member = await activeMember(db, tripId, memberId);
      if (member.userId || member.contactPhone || member.participantType !== 'ADULT')
        conflict('Only unclaimed adults without a phone qualify');
      await validateClaimPhone(db, tripId, member.id, phone);
      const linkCode = opaqueToken();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 10 * 60_000);
      await db.accountToken.updateMany({
        where: { memberId, consumedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      const token = await db.accountToken.create({
        data: {
          purpose: 'LINK_MEMBER',
          memberId,
          issuedByUserId: actor.id,
          mobileNumber: phone,
          tokenHash: this.auth.tokenHash('member-link', linkCode),
          createdAt: now,
          expiresAt,
        },
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'ISSUE',
        entityType: 'MemberLink',
        entityId: token.id,
      });
      return { linkCode, expiresAt };
    });
  }

  async useLink(actor: Actor, tripId: string, op: Operation, linkCode: string) {
    await this.auth.throttle('LINK_MEMBER', { key: `redeem:${actor.id}`, max: 30 });
    return this.access.perform(actor, tripId, op, async (db, current) => {
      const trip = await lockTrip(db, tripId);
      await this.auth.confirmActor(db, current);
      return async () => {
        checkStatus(trip, 'ACTIVE');
        const token = await db.accountToken.findUnique({
          where: { tokenHash: this.auth.tokenHash('member-link', linkCode) },
        });
        const now = new Date();
        if (
          !token?.memberId ||
          token.purpose !== 'LINK_MEMBER' ||
          token.mobileNumber !== current.mobileNumber ||
          token.revokedAt ||
          token.consumedAt ||
          token.expiresAt <= now
        ) {
          throw new AppError(404, 'NOT_FOUND', 'Claim code not found');
        }
        const member = await activeMember(db, tripId, token.memberId);
        if (member.userId || member.contactPhone || member.participantType !== 'ADULT')
          conflict('This member can no longer be claimed');
        if (await db.tripMember.findUnique({ where: { tripId_userId: { tripId, userId: current.id } } })) {
          conflict('The account already has a roster record for this trip');
        }
        await validateClaimPhone(db, tripId, member.id, current.mobileNumber);
        await db.accountToken.update({ where: { id: token.id }, data: { consumedAt: now } });
        const row = await db.tripMember.update({
          where: { id: member.id },
          data: {
            userId: current.id,
            contactPhone: current.mobileNumber,
            joinedAt: now,
            version: { increment: 1 },
          },
          select: memberSelect,
        });
        await this.rosterChanged({ db, actor: current, trip }, 'LINK', row, member);
        return row;
      };
    });
  }

  private async rosterChanged(
    ctx: TripContext,
    action: string,
    after: MemberRecord,
    before?: unknown,
    reason?: string,
  ) {
    const totals = await ctx.db.tripMember.aggregate({
      where: { tripId: ctx.trip.id, status: 'ACTIVE', isParticipant: true },
      _sum: { targetPaise: true },
    });
    moneyBound(totals._sum.targetPaise ?? 0n);
    await financeChanged(ctx.db, ctx.trip.id);
    await audit(ctx.db, {
      tripId: ctx.trip.id,
      actorUserId: ctx.actor.id,
      action,
      entityType: 'TripMember',
      entityId: after.id,
      before,
      after: { ...after, ...(reason ? { reason } : {}) },
    });
  }
}

function rowContact(before: { contactPhone: string | null }, changes: { contactPhone?: string | null }) {
  return changes.contactPhone === undefined ? before.contactPhone : changes.contactPhone;
}

export function activeMember(db: Db, tripId: string, id: string) {
  return db.tripMember
    .findFirst({ where: { id, tripId, status: 'ACTIVE' } })
    .then((row) => requireValue(row, 'Active member not found'));
}

export function familyBalances(db: Db, tripId: string, memberId: string) {
  return db.tripMember
    .findMany({
      where: { tripId, status: 'ACTIVE', ...familyFilter(memberId) },
      select: memberSelect,
      orderBy: [{ participantType: 'asc' }, { id: 'asc' }],
    })
    .then((rows) => memberBalances(db, tripId, rows));
}

async function validateClaimPhone(db: Db, tripId: string, id: string, contactPhone: string) {
  const other = await db.tripMember.findFirst({
    where: { tripId, id: { not: id }, contactPhone, status: 'ACTIVE' },
    select: { id: true },
  });
  if (other) conflict('Another active roster record uses this phone');
}

async function validateRosterShape(
  db: Db,
  tripId: string,
  input: {
    participantType: 'ADULT' | 'CHILD';
    guardianMemberId?: string | null;
    contactPhone?: string | null;
  },
  id?: string,
) {
  if (input.participantType === 'ADULT') {
    if (input.guardianMemberId) invalid('An adult cannot have a guardian');
    if (input.contactPhone)
      await validateClaimPhone(db, tripId, id ?? '00000000-0000-0000-0000-000000000000', input.contactPhone);
    return;
  }
  if (input.contactPhone || !input.guardianMemberId || input.guardianMemberId === id)
    invalid('A child requires an adult guardian and cannot have a phone');
  const guardian = await activeMember(db, tripId, input.guardianMemberId);
  if (!guardian.isParticipant || guardian.participantType !== 'ADULT')
    invalid('Guardian must be an active adult participant');
}

async function hasDependencies(db: Db, tripId: string, id: string) {
  return Boolean(
    (await db.tripMember.findFirst({
      where: { tripId, guardianMemberId: id, status: 'ACTIVE' },
      select: { id: true },
    })) ||
    (await db.collection.findFirst({
      where: { tripId, voidedAt: null, OR: [{ memberId: id }, { paidByMemberId: id }] },
      select: { id: true },
    })) ||
    (await db.expense.findFirst({
      where: { tripId, payerMemberId: id, voidedAt: null },
      select: { id: true },
    })),
  );
}
