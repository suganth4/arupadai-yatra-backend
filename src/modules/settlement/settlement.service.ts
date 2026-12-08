import type { z } from 'zod';
import { conflict, invalid, requireValue } from '../../utils/appError.ts';
import type { Actor } from '../auth/auth.service.ts';
import { financeTotals } from '../finance/finance.repository.ts';
import { voidFields } from '../finance/finance.service.ts';
import {
  checkStatus,
  type MemberContext,
  type Operation,
  type TripAccess,
  type TripContext,
} from '../trips/trip-access.ts';
import { audit, familyFilter, tripDto, tripSelect } from '../trips/trip.repository.ts';
import { activeMember } from '../trips/trip.service.ts';
import { allocateExpenses, type AllocationMember } from './allocation.ts';
import { lineSelect, movementSelect, runForTrip, settlementTotals } from './settlement.repository.ts';
import type { movementBody } from './settlement.schemas.ts';

export class SettlementService {
  constructor(private readonly access: TripAccess) {}

  preview(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, true, (ctx) => {
      checkStatus(ctx.trip, 'ACTIVE');
      return computePreview(ctx);
    });
  }

  finalize(actor: Actor, tripId: string, op: Operation, expectedRevision: bigint) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const { db, trip } = ctx;
      if (trip.financeRevision !== expectedRevision)
        conflict('Trip finances changed. Refresh the preview.', 'STALE_FINANCE_REVISION');
      const preview = await computePreview(ctx);
      const run = await db.settlementRun.create({
        data: {
          tripId,
          createdByUserId: actor.id,
          financeRevision: preview.financeRevision,
          participantCount: preview.participantCount,
          totalExpenseWeight: preview.totalExpenseWeight,
          totalCollectedPaise: preview.totalCollectedPaise,
          totalExpensePaise: preview.totalExpensePaise,
          groupExpensePaise: preview.groupExpensePaise,
          cashBeforePaise: preview.cashBeforePaise,
        },
      });
      await db.settlement.createMany({
        data: preview.lines.map(
          ({ memberId, expenseWeight, contributionPaise, personalExpensePaise, sharePaise, netPaise }) => ({
            tripId,
            runId: run.id,
            memberId,
            expenseWeight,
            contributionPaise,
            personalExpensePaise,
            sharePaise,
            netPaise,
          }),
        ),
      });
      const updated = await db.trip.update({
        where: { id: tripId },
        data: { status: 'LOCKED', lockedAt: new Date(), version: { increment: 1 } },
        select: tripSelect,
      });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'FINALIZE',
        entityType: 'SettlementRun',
        entityId: run.id,
        after: run,
      });
      return finalView({ ...ctx, trip: updated });
    });
  }

  get(actor: Actor, tripId: string) {
    return this.access.read(actor, tripId, false, finalView);
  }

  record(
    actor: Actor,
    tripId: string,
    settlementId: string,
    op: Operation,
    input: z.infer<typeof movementBody>,
  ) {
    return this.access.write(
      actor,
      tripId,
      op,
      async ({ db }) => {
        const settlement = requireValue(
          await db.settlement.findFirst({
            where: { tripId, id: settlementId },
            select: { memberId: true, netPaise: true, member: { select: { guardianMemberId: true } } },
          }),
          'Settlement not found',
        );
        const net = settlement.netPaise;
        if (net === 0n || input.direction !== (net > 0n ? 'REFUND_PAID' : 'DUE_RECEIVED'))
          invalid('Movement direction does not match the balance');
        const recipient = await activeMember(db, tripId, input.counterpartyMemberId);
        if (recipient.id !== settlement.memberId && recipient.id !== settlement.member.guardianMemberId) {
          invalid('Counterparty must be the beneficiary or the child’s guardian');
        }
        const already = await db.settlementTransaction.aggregate({
          where: { tripId, settlementId, direction: input.direction, voidedAt: null },
          _sum: { amountPaise: true },
        });
        if ((already._sum.amountPaise ?? 0n) + input.amountPaise > (net > 0n ? net : -net)) {
          conflict('Amount exceeds the outstanding balance', 'EXCESS_MOVEMENT');
        }
        const row = await db.settlementTransaction.create({
          data: { ...input, tripId, settlementId, createdByUserId: actor.id },
          select: movementSelect,
        });
        const run = requireValue(await runForTrip(db, tripId));
        if ((await settlementTotals(db, tripId, run.cashBeforePaise)).cashRemainingPaise < 0n) {
          conflict('Insufficient group cash', 'INSUFFICIENT_CASH');
        }
        await audit(db, {
          tripId,
          actorUserId: actor.id,
          action: 'RECORD',
          entityType: 'SettlementTransaction',
          entityId: row.id,
          after: row,
        });
        return row;
      },
      { status: 'LOCKED' },
    );
  }

  void(actor: Actor, tripId: string, transactionId: string, op: Operation, reason: string) {
    return this.access.write(
      actor,
      tripId,
      op,
      async ({ db }) => {
        const before = requireValue(
          await db.settlementTransaction.findFirst({
            where: { tripId, id: transactionId },
            select: movementSelect,
          }),
          'Settlement movement not found',
        );
        if (before.voidedAt) conflict('Movement is already voided');
        const row = await db.settlementTransaction.update({
          where: { id: transactionId },
          data: voidFields(actor.id, reason),
          select: movementSelect,
        });
        const run = requireValue(await runForTrip(db, tripId));
        if ((await settlementTotals(db, tripId, run.cashBeforePaise)).cashRemainingPaise < 0n) {
          conflict('Voiding this movement would produce negative cash', 'INSUFFICIENT_CASH');
        }
        await audit(db, {
          tripId,
          actorUserId: actor.id,
          action: 'VOID',
          entityType: 'SettlementTransaction',
          entityId: transactionId,
          before,
          after: { ...row, voidReason: reason },
        });
        return row;
      },
      { status: 'LOCKED' },
    );
  }

  close(actor: Actor, tripId: string, op: Operation) {
    return this.access.write(
      actor,
      tripId,
      op,
      async ({ db, trip }) => {
        const run = requireValue(await runForTrip(db, tripId));
        const totals = await settlementTotals(db, tripId, run.cashBeforePaise);
        if (
          totals.cashRemainingPaise !== 0n ||
          totals.refundPendingPaise !== 0n ||
          totals.duePendingPaise !== 0n
        ) {
          conflict('Clear all settlement balances and group cash before closing', 'OUTSTANDING_SETTLEMENT');
        }
        const row = await db.trip.update({
          where: { id: tripId },
          data: { status: 'CLOSED', version: { increment: 1 } },
          select: tripSelect,
        });
        await audit(db, {
          tripId,
          actorUserId: actor.id,
          action: 'CLOSE',
          entityType: 'Trip',
          entityId: tripId,
          before: trip,
          after: row,
        });
        return tripDto(row);
      },
      { status: 'LOCKED' },
    );
  }
}

async function computePreview({ db, trip }: TripContext) {
  const tripId = trip.id;
  const members = await db.tripMember.findMany({ where: { tripId, status: 'ACTIVE', isParticipant: true } });
  const eligible = new Map<string, AllocationMember>();
  const byId = new Map(members.map((member) => [member.id, member]));
  for (const member of members) {
    const child = member.participantType === 'CHILD';
    const guardian = member.guardianMemberId ? byId.get(member.guardianMemberId) : undefined;
    if (member.expenseWeight !== (child ? 1 : 2) || (child && guardian?.participantType !== 'ADULT')) {
      invalid('The participant roster contains invalid weights or guardians');
    }
    eligible.set(member.id, {
      memberId: member.id,
      name: member.name,
      participantType: member.participantType,
      expenseWeight: member.expenseWeight,
      contributionPaise: 0n,
      personalExpensePaise: 0n,
    });
  }
  const totals = await financeTotals(db, tripId);
  if (totals.cashPaise < 0n) conflict('Group cash is negative');
  const collections = await db.collection.groupBy({
    by: ['memberId', 'paidByMemberId'],
    where: { tripId, voidedAt: null },
    _sum: { amountPaise: true },
  });
  for (const collection of collections) {
    const beneficiary = eligible.get(collection.memberId);
    if (!beneficiary || (collection.paidByMemberId && !eligible.has(collection.paidByMemberId)))
      invalid('Contribution refers to an ineligible participant');
    beneficiary.contributionPaise += collection._sum.amountPaise ?? 0n;
  }
  const expenses = await db.expense.groupBy({
    by: ['fundingSource', 'payerMemberId'],
    where: { tripId, voidedAt: null },
    _sum: { amountPaise: true },
  });
  for (const expense of expenses) {
    if (expense.fundingSource === 'GROUP_FUNDS') {
      if (expense.payerMemberId) invalid('Group expense has a member payer');
      continue;
    }
    const payer = expense.payerMemberId ? eligible.get(expense.payerMemberId) : undefined;
    if (!payer) invalid('Member expense refers to an ineligible payer');
    payer.personalExpensePaise += expense._sum.amountPaise ?? 0n;
  }
  const allocation = allocateExpenses(totals.expensePaise, [...eligible.values()]);
  if (allocation.totalRefundPaise - allocation.totalDuePaise !== totals.cashPaise) {
    conflict('Settlement totals do not reconcile');
  }
  return {
    financeRevision: trip.financeRevision,
    participantCount: eligible.size,
    totalCollectedPaise: totals.collectedPaise,
    totalExpensePaise: totals.expensePaise,
    groupExpensePaise: totals.groupExpensePaise,
    cashBeforePaise: totals.cashPaise,
    ...allocation,
  };
}

async function finalView({ db, trip, member }: MemberContext) {
  const run = requireValue(await runForTrip(db, trip.id), 'Settlement has not been finalized');
  const rows = await db.settlement.findMany({
    where: {
      tripId: trip.id,
      runId: run.id,
      ...(member.role === 'ADMIN' ? {} : { member: familyFilter(member.id) }),
    },
    orderBy: { memberId: 'asc' },
    select: {
      id: true,
      ...lineSelect,
      member: { select: { name: true, participantType: true } },
      settlementTransactionsBySettlement: {
        select: movementSelect,
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      },
    },
  });
  const items = rows.map(({ id, member, settlementTransactionsBySettlement: transactions, ...fields }) => {
    const net = fields.netPaise;
    const settledPaise = transactions
      .filter((row) => !row.voidedAt && row.direction === (net > 0n ? 'REFUND_PAID' : 'DUE_RECEIVED'))
      .reduce((sum, row) => sum + row.amountPaise, 0n);
    const outstandingPaise = (net > 0n ? net : -net) - settledPaise;
    const status =
      net === 0n
        ? 'NO_BALANCE'
        : net > 0n
          ? outstandingPaise === 0n
            ? 'RETURNED'
            : settledPaise > 0n
              ? 'PARTIALLY_RETURNED'
              : 'NOT_RETURNED'
          : outstandingPaise === 0n
            ? 'RECEIVED'
            : settledPaise > 0n
              ? 'PARTIALLY_RECEIVED'
              : 'DUE';
    return { id, line: { ...fields, ...member }, settledPaise, outstandingPaise, status, transactions };
  });
  return {
    runId: run.id,
    tripStatus: trip.status,
    ...(await settlementTotals(db, trip.id, run.cashBeforePaise)),
    items,
  };
}
