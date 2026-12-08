import type { z } from 'zod';
import { conflict, invalid, requireValue } from '../../utils/appError.ts';
import { page, pagination, type Db } from '../../utils/db.ts';
import { checkVersion, type pageQuery } from '../../utils/validation.ts';
import type { Actor } from '../auth/auth.service.ts';
import type { Operation, TripAccess, TripContext } from '../trips/trip-access.ts';
import { audit, familyFilter, financeChanged } from '../trips/trip.repository.ts';
import { activeMember } from '../trips/trip.service.ts';
import {
  categorySelect,
  collectionDto,
  collectionSelect,
  expenseSelect,
  financeTotals,
} from './finance.repository.ts';
import type {
  createCollectionBody,
  createExpenseBody,
  editCollectionBody,
  editExpenseBody,
} from './finance.schemas.ts';

type VoidInput = { expectedVersion: number; reason: string };

export class FinanceService {
  constructor(private readonly access: TripAccess) {}

  collections(actor: Actor, tripId: string, input: z.infer<typeof pageQuery>) {
    return this.access.read(actor, tripId, false, async ({ db, member }) => {
      const { where, orderBy, take, limit } = pagination(input);
      const rows = await db.collection.findMany({
        where: {
          ...where,
          tripId,
          ...(member.role === 'ADMIN' ? {} : { member: { status: 'ACTIVE', ...familyFilter(member.id) } }),
        },
        orderBy,
        take,
        select: collectionSelect,
      });
      return page(rows, limit, collectionDto);
    });
  }

  createCollection(actor: Actor, tripId: string, op: Operation, input: z.infer<typeof createCollectionBody>) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      await checkCollectionPayer(ctx.db, tripId, input.memberId, input.paidByMemberId);
      const row = await ctx.db.collection.create({
        data: { ...input, tripId, createdByUserId: actor.id },
        select: collectionSelect,
      });
      await moneyChanged(ctx, 'Collection', 'CREATE', row);
      return collectionDto(row);
    });
  }

  editCollection(
    actor: Actor,
    tripId: string,
    id: string,
    op: Operation,
    input: z.infer<typeof editCollectionBody>,
  ) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const before = requireValue(
        await ctx.db.collection.findFirst({ where: { tripId, id }, select: collectionSelect }),
      );
      const { expectedVersion, ...updates } = input;
      checkEditable(before, expectedVersion);
      if (updates.paidByMemberId !== undefined && updates.paidByMemberId !== before.paidByMemberId) {
        await checkCollectionPayer(ctx.db, tripId, before.memberId, updates.paidByMemberId);
      }
      const row = await ctx.db.collection.update({
        where: { id },
        data: { ...updates, version: { increment: 1 } },
        select: collectionSelect,
      });
      await moneyChanged(ctx, 'Collection', 'UPDATE', row, before);
      return collectionDto(row);
    });
  }

  voidCollection(actor: Actor, tripId: string, id: string, op: Operation, input: VoidInput) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const before = requireValue(
        await ctx.db.collection.findFirst({ where: { tripId, id }, select: collectionSelect }),
      );
      checkEditable(before, input.expectedVersion);
      const row = await ctx.db.collection.update({
        where: { id },
        data: { ...voidFields(actor.id, input.reason), version: { increment: 1 } },
        select: collectionSelect,
      });
      await moneyChanged(ctx, 'Collection', 'VOID', { ...row, voidReason: input.reason }, before);
      return collectionDto(row);
    });
  }

  categories() {
    return this.access.db.expenseCategory.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      select: categorySelect,
    });
  }

  expenses(actor: Actor, tripId: string, input: z.infer<typeof pageQuery>) {
    return this.access.read(actor, tripId, false, async ({ db }) => {
      const { where, orderBy, take, limit } = pagination(input);
      return page(
        await db.expense.findMany({ where: { ...where, tripId }, orderBy, take, select: expenseSelect }),
        limit,
        (row) => row,
      );
    });
  }

  createExpense(actor: Actor, tripId: string, op: Operation, input: z.infer<typeof createExpenseBody>) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      await checkCategory(ctx.db, input.categoryId);
      await checkExpensePayer(ctx.db, tripId, input.fundingSource, input.payerMemberId);
      const row = await ctx.db.expense.create({
        data: { ...input, tripId, createdByUserId: actor.id },
        select: expenseSelect,
      });
      await moneyChanged(ctx, 'Expense', 'CREATE', row);
      return row;
    });
  }

  editExpense(
    actor: Actor,
    tripId: string,
    id: string,
    op: Operation,
    input: z.infer<typeof editExpenseBody>,
  ) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const before = requireValue(
        await ctx.db.expense.findFirst({ where: { tripId, id }, select: expenseSelect }),
      );
      const { expectedVersion, ...updates } = input;
      checkEditable(before, expectedVersion);
      if (updates.categoryId !== undefined && updates.categoryId !== before.categoryId)
        await checkCategory(ctx.db, updates.categoryId);
      const fundingSource = updates.fundingSource ?? before.fundingSource;
      const payer = updates.payerMemberId === undefined ? before.payerMemberId : updates.payerMemberId;
      await checkExpensePayer(ctx.db, tripId, fundingSource, payer);
      const row = await ctx.db.expense.update({
        where: { id },
        data: { ...updates, version: { increment: 1 } },
        select: expenseSelect,
      });
      await moneyChanged(ctx, 'Expense', 'UPDATE', row, before);
      return row;
    });
  }

  voidExpense(actor: Actor, tripId: string, id: string, op: Operation, input: VoidInput) {
    return this.access.write(actor, tripId, op, async (ctx) => {
      const before = requireValue(
        await ctx.db.expense.findFirst({ where: { tripId, id }, select: expenseSelect }),
      );
      checkEditable(before, input.expectedVersion);
      const row = await ctx.db.expense.update({
        where: { id },
        data: { ...voidFields(actor.id, input.reason), version: { increment: 1 } },
        select: expenseSelect,
      });
      await moneyChanged(ctx, 'Expense', 'VOID', { ...row, voidReason: input.reason }, before);
      return row;
    });
  }
}

function checkEditable(row: { version: number; voidedAt: Date | null }, expectedVersion: number) {
  checkVersion(row, expectedVersion);
  if (row.voidedAt) conflict('Voided records cannot be edited');
}

export function voidFields(actorId: string, reason: string) {
  return { voidedAt: new Date(), voidedByUserId: actorId, voidReason: reason };
}

async function moneyChanged<T extends { id: string }>(
  ctx: TripContext,
  entityType: string,
  action: string,
  row: T,
  before?: unknown,
) {
  if ((await financeTotals(ctx.db, ctx.trip.id)).cashPaise < 0n)
    conflict('Insufficient group cash', 'INSUFFICIENT_CASH');
  await financeChanged(ctx.db, ctx.trip.id);
  await audit(ctx.db, {
    tripId: ctx.trip.id,
    actorUserId: ctx.actor.id,
    action,
    entityType,
    entityId: row.id,
    before,
    after: row,
  });
}

async function checkCollectionPayer(db: Db, tripId: string, memberId: string, payerId?: string | null) {
  const member = await activeMember(db, tripId, memberId);
  if (!member.isParticipant) invalid('Only active participants can receive contributions');
  if (!payerId || payerId === memberId) return;
  const payer = await activeMember(db, tripId, payerId);
  if (!payer.isParticipant || payer.id !== member.guardianMemberId)
    invalid('Payer must be the participant or the child’s guardian');
}

async function checkCategory(db: Db, id: string) {
  requireValue(
    await db.expenseCategory.findFirst({ where: { id, isActive: true }, select: { id: true } }),
    'Active expense category not found',
  );
}

async function checkExpensePayer(
  db: Db,
  tripId: string,
  fundingSource: 'GROUP_FUNDS' | 'MEMBER_FUNDS',
  payer?: string | null,
) {
  if (fundingSource === 'GROUP_FUNDS') {
    if (payer) invalid('Group-funded expenses cannot have a member payer');
    return;
  }
  if (!payer) invalid('Member-funded expenses require a payer');
  if (!(await activeMember(db, tripId, payer)).isParticipant) invalid('Payer must be an active participant');
}
