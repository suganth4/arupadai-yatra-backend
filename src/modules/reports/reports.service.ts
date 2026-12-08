import type { z } from 'zod';
import { page, pagination } from '../../utils/db.ts';
import type { pageQuery } from '../../utils/validation.ts';
import type { Actor } from '../auth/auth.service.ts';
import { financeTotals } from '../finance/finance.repository.ts';
import { runForTrip, settlementTotals } from '../settlement/settlement.repository.ts';
import type { MemberContext, TripAccess } from '../trips/trip-access.ts';
import { memberSelect } from '../trips/trip.repository.ts';
import { familyBalances, memberBalances } from '../trips/trip.service.ts';

export class ReportsService {
  constructor(private readonly access: TripAccess) {}

  summary(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, false, summary);
  }

  report(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, true, async (ctx) => {
      const groups = await ctx.db.expense.groupBy({
        by: ['categoryId'],
        where: { tripId, voidedAt: null },
        _sum: { amountPaise: true },
        orderBy: { categoryId: 'asc' },
      });
      const categories = await ctx.db.expenseCategory.findMany({
        where: { isVehicleExpense: true },
        select: { id: true },
      });
      const vehicles = new Set(categories.map((category) => category.id));
      const categoryTotals = groups.map((group) => ({
        categoryId: group.categoryId,
        amountPaise: group._sum.amountPaise ?? 0n,
      }));
      const vehicleExpensePaise = categoryTotals.reduce(
        (sum, group) => (vehicles.has(group.categoryId) ? sum + group.amountPaise : sum),
        0n,
      );
      return { summary: await summary(ctx), categoryTotals, vehicleExpensePaise };
    });
  }

  audit(actor: Actor, tripId: string, input: z.infer<typeof pageQuery>) {
    return this.access.read(actor, tripId, true, async ({ db }) => {
      const { where, orderBy, take, limit } = pagination(input);
      const rows = await db.auditLog.findMany({
        where: { ...where, tripId },
        orderBy,
        take,
        select: {
          id: true,
          action: true,
          entityType: true,
          entityId: true,
          actorUserId: true,
          createdAt: true,
        },
      });
      return page(rows, limit, (row) => row);
    });
  }
}

async function summary({ db, trip, member }: MemberContext) {
  const tripId = trip.id;
  const members = await db.tripMember.findMany({
    where: { tripId, status: 'ACTIVE', isParticipant: true },
    select: memberSelect,
  });
  const balances = await memberBalances(db, tripId, members);
  const { cashPaise, ...totals } = await financeTotals(db, tripId);
  const totalTemples = await db.templeVisit.count({ where: { tripId } });
  const completedTemples = await db.templeVisit.count({ where: { tripId, status: 'COMPLETED' } });
  const run = await runForTrip(db, tripId);
  const settlement = run ? await settlementTotals(db, tripId, run.cashBeforePaise) : undefined;
  const adultCount = members.filter((row) => row.participantType === 'ADULT').length;
  return {
    adultCount,
    childCount: members.length - adultCount,
    targetPaise: members.reduce((sum, row) => sum + row.targetPaise, 0n),
    ...totals,
    pendingContributionPaise: balances.reduce((sum, row) => sum + row.pendingPaise, 0n),
    cashPaise: settlement?.cashRemainingPaise ?? cashPaise,
    completedTemples,
    totalTemples,
    myFamily: await familyBalances(db, tripId, member.id),
    ...(settlement ? { settlement } : {}),
  };
}
