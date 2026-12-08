import type { TripJoinCode } from '../../generated/prisma/client.ts';
import type { Db } from '../../utils/db.ts';
import { requireValue } from '../../utils/appError.ts';

export const tripSelect = {
  id: true,
  name: true,
  startPlace: true,
  startDate: true,
  endDate: true,
  defaultTargetPaise: true,
  childDefaultTargetPaise: true,
  vehicle: true,
  driverDetails: true,
  status: true,
  version: true,
  financeRevision: true,
} as const;

export const memberSelect = {
  id: true,
  tripId: true,
  userId: true,
  name: true,
  role: true,
  isParticipant: true,
  status: true,
  targetPaise: true,
  participantType: true,
  guardianMemberId: true,
  expenseWeight: true,
  version: true,
} as const;

export function tripDto<T extends { startDate: Date; endDate: Date }>(trip: T) {
  return {
    ...trip,
    startDate: trip.startDate.toISOString().slice(0, 10),
    endDate: trip.endDate.toISOString().slice(0, 10),
  };
}

export function invitationDto(code: TripJoinCode, origin: string) {
  return {
    tripId: code.tripId,
    tripCode: code.code,
    inviteUrl: new URL('/join/' + encodeURIComponent(code.code), origin).href,
    expiresAt: code.expiresAt,
  };
}

export async function lockTrip(db: Db, id: string) {
  await db.$queryRaw`SELECT id FROM trips WHERE id = ${id}::uuid FOR UPDATE`;
  return requireValue(await db.trip.findUnique({ where: { id }, select: tripSelect }), 'Trip not found');
}

export function familyFilter(memberId: string) {
  return { OR: [{ id: memberId }, { guardianMemberId: memberId }] };
}

export function financeChanged(db: Db, tripId: string) {
  return db.trip.update({
    where: { id: tripId },
    data: { financeRevision: { increment: 1 } },
    select: { id: true },
  });
}

export function audit(
  db: Db,
  event: {
    tripId: string;
    actorUserId: string;
    action: string;
    entityType: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
  },
) {
  const { before, after, ...fields } = event;
  const omitted = new Set([
    'contactPhone',
    'mobileNumber',
    'email',
    'code',
    'objectKey',
    'notes',
    'reference',
    'driverDetails',
    'originalName',
  ]);
  function sanitize(value: unknown) {
    return JSON.parse(
      JSON.stringify(value, (key, field) =>
        omitted.has(key) ? undefined : typeof field === 'bigint' ? field.toString() : field,
      ),
    );
  }
  return db.auditLog.create({
    data: {
      ...fields,
      beforeData: before === undefined ? undefined : sanitize(before),
      afterData: after === undefined ? undefined : sanitize(after),
    },
  });
}
