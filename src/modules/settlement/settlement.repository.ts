import type { Db } from '../../utils/db.ts';
import { moneyBound } from '../../utils/validation.ts';

export const movementSelect = {
  id: true,
  settlementId: true,
  counterpartyMemberId: true,
  direction: true,
  amountPaise: true,
  method: true,
  paidAt: true,
  reference: true,
  voidedAt: true,
} as const;

export const lineSelect = {
  memberId: true,
  expenseWeight: true,
  contributionPaise: true,
  personalExpensePaise: true,
  sharePaise: true,
  netPaise: true,
} as const;

export async function settlementTotals(db: Db, tripId: string, cashBeforePaise: bigint) {
  const [row] = await db.$queryRaw<{ refund: string; due: string; paid: string; received: string }[]>`
    SELECT
      (SELECT COALESCE(SUM(net_paise) FILTER (WHERE net_paise > 0), 0)::text FROM settlements WHERE trip_id = ${tripId}::uuid) AS refund,
      (SELECT COALESCE(-SUM(net_paise) FILTER (WHERE net_paise < 0), 0)::text FROM settlements WHERE trip_id = ${tripId}::uuid) AS due,
      COALESCE(SUM(amount_paise) FILTER (WHERE direction = 'REFUND_PAID'), 0)::text AS paid,
      COALESCE(SUM(amount_paise) FILTER (WHERE direction = 'DUE_RECEIVED'), 0)::text AS received
    FROM settlement_transactions WHERE trip_id = ${tripId}::uuid AND voided_at IS NULL
  `;
  const totalRefundPaise = moneyBound(BigInt(row.refund));
  const totalDuePaise = moneyBound(BigInt(row.due));
  const refundPaidPaise = moneyBound(BigInt(row.paid));
  const dueReceivedPaise = moneyBound(BigInt(row.received));
  return {
    cashRemainingPaise: moneyBound(cashBeforePaise + dueReceivedPaise - refundPaidPaise),
    totalRefundPaise,
    refundPaidPaise,
    refundPendingPaise: totalRefundPaise - refundPaidPaise,
    totalDuePaise,
    dueReceivedPaise,
    duePendingPaise: totalDuePaise - dueReceivedPaise,
  };
}

export const runForTrip = (db: Db, tripId: string) => db.settlementRun.findUnique({ where: { tripId } });
