import type { z } from 'zod';
import { invalid, requireValue } from '../../utils/appError.ts';
import { page } from '../../utils/db.ts';
import { checkVersion, type pageQuery } from '../../utils/validation.ts';
import type { Actor } from '../auth/auth.service.ts';
import type { Operation, TripAccess } from '../trips/trip-access.ts';
import { audit } from '../trips/trip.repository.ts';
import type { createStopBody, editStopBody, updateVisitBody } from './journey.schemas.ts';

const visitSelect = {
  id: true,
  templeId: true,
  status: true,
  visitAt: true,
  notes: true,
  version: true,
} as const;
const stopSelect = {
  id: true,
  place: true,
  stopType: true,
  stoppedAt: true,
  notes: true,
  version: true,
} as const;

export class JourneyService {
  constructor(private readonly access: TripAccess) {}

  visits(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, false, ({ db }) =>
      db.templeVisit.findMany({
        where: { tripId },
        orderBy: { temple: { sortOrder: 'asc' } },
        select: visitSelect,
      }),
    );
  }

  updateVisit(
    actor: Actor,
    tripId: string,
    visitId: string,
    op: Operation,
    input: z.infer<typeof updateVisitBody>,
  ) {
    return this.access.write(actor, tripId, op, async ({ db }) => {
      const before = requireValue(
        await db.templeVisit.findFirst({ where: { tripId, id: visitId }, select: visitSelect }),
      );
      const { expectedVersion, ...updates } = input;
      checkVersion(before, expectedVersion);
      if (input.status === 'COMPLETED' && !(input.visitAt === undefined ? before.visitAt : input.visitAt)) {
        invalid('A completed visit requires a date and time');
      }
      const row = await db.templeVisit.update({
        where: { id: visitId },
        data: { ...updates, updatedByUserId: actor.id, version: { increment: 1 } },
        select: visitSelect,
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'UPDATE',
        entityType: 'TempleVisit',
        entityId: visitId,
        before,
        after: row,
      });
      return row;
    });
  }

  stops(actor: Actor, tripId: string, { cursor, limit = 20 }: z.infer<typeof pageQuery>) {
    return this.access.read(actor, tripId, false, async ({ db }) => {
      const previous =
        cursor &&
        requireValue(
          await db.journeyStop.findFirst({
            where: { tripId, id: cursor },
            select: { id: true, stoppedAt: true },
          }),
        );
      const rows = await db.journeyStop.findMany({
        where: {
          tripId,
          ...(previous
            ? {
                OR: [
                  { stoppedAt: { gt: previous.stoppedAt } },
                  { stoppedAt: previous.stoppedAt, id: { gt: previous.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ stoppedAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        select: stopSelect,
      });
      return page(rows, limit, (row) => row);
    });
  }

  createStop(actor: Actor, tripId: string, op: Operation, input: z.infer<typeof createStopBody>) {
    return this.access.write(actor, tripId, op, async ({ db }) => {
      const row = await db.journeyStop.create({
        data: { ...input, tripId, createdByUserId: actor.id },
        select: stopSelect,
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'CREATE',
        entityType: 'JourneyStop',
        entityId: row.id,
        after: row,
      });
      return row;
    });
  }

  editStop(actor: Actor, tripId: string, stopId: string, op: Operation, input: z.infer<typeof editStopBody>) {
    return this.access.write(actor, tripId, op, async ({ db }) => {
      const before = requireValue(
        await db.journeyStop.findFirst({ where: { tripId, id: stopId }, select: stopSelect }),
      );
      const { expectedVersion, ...updates } = input;
      checkVersion(before, expectedVersion);
      const row = await db.journeyStop.update({
        where: { id: stopId },
        data: { ...updates, version: { increment: 1 } },
        select: stopSelect,
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'UPDATE',
        entityType: 'JourneyStop',
        entityId: stopId,
        before,
        after: row,
      });
      return row;
    });
  }
}
