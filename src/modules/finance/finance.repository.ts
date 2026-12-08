import type { Collection } from '../../generated/prisma/client.ts';
import type { Db } from '../../utils/db.ts';
import { moneyBound } from '../../utils/validation.ts';

export const collectionSelect = {
  id: true,
  tripId: true,
  memberId: true,
  paidByMemberId: true,
  amountPaise: true,
  paidOn: true,
  method: true,
  reference: true,
  version: true,
  voidedAt: true,
} as const;

export const expenseSelect = {
  id: true,
  tripId: true,
  categoryId: true,
  title: true,
  place: true,
  amountPaise: true,
  expenseAt: true,
  fundingSource: true,
  payerMemberId: true,
  method: true,
  notes: true,
  version: true,
  voidedAt: true,
} as const;

export const categorySelect = {
  id: true,
  code: true,
  name: true,
  isVehicleExpense: true,
  sortOrder: true,
} as const;

export function collectionDto(row: Pick<Collection, keyof typeof collectionSelect>) {
  return { ...row, paidOn: row.paidOn.toISOString().slice(0, 10) };
}

export async function financeTotals(db: Db, tripId: string) {
  const [row] = await db.$queryRaw<{ collected: string; expense: string; group_expense: string }[]>`
    SELECT
      (SELECT COALESCE(SUM(amount_paise), 0)::text FROM collections WHERE trip_id = ${tripId}::uuid AND voided_at IS NULL) AS collected,
      COALESCE(SUM(amount_paise), 0)::text AS expense,
      COALESCE(SUM(amount_paise) FILTER (WHERE funding_source = 'GROUP_FUNDS'), 0)::text AS group_expense
    FROM expenses WHERE trip_id = ${tripId}::uuid AND voided_at IS NULL
  `;
  const collectedPaise = moneyBound(BigInt(row.collected));
  const expensePaise = moneyBound(BigInt(row.expense));
  const groupExpensePaise = moneyBound(BigInt(row.group_expense));
  return { collectedPaise, expensePaise, groupExpensePaise, cashPaise: collectedPaise - groupExpensePaise };
}
