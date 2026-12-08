import { invalid } from '../../utils/appError.ts';
import { moneyBound } from '../../utils/validation.ts';

export type AllocationMember = {
  memberId: string;
  name: string;
  participantType: 'ADULT' | 'CHILD';
  expenseWeight: number;
  contributionPaise: bigint;
  personalExpensePaise: bigint;
};

export function allocateExpenses(expense: bigint, members: AllocationMember[]) {
  const totalExpenseWeight = members.reduce((sum, member) => sum + member.expenseWeight, 0);
  if (!members.length || !totalExpenseWeight || totalExpenseWeight > 2147483647)
    invalid('Settlement requires eligible participants');
  const weight = BigInt(totalExpenseWeight);
  const rows = members.map((member) => {
    const weighted = expense * BigInt(member.expenseWeight);
    return { member, share: weighted / weight, remainder: weighted % weight };
  });
  let remaining = expense - rows.reduce((sum, row) => sum + row.share, 0n);
  rows.sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.member.memberId < b.member.memberId ? -1 : a.member.memberId > b.member.memberId ? 1 : 0;
  });
  for (const row of rows) {
    if (remaining === 0n) break;
    row.share++;
    remaining--;
  }
  const lines = rows
    .map(({ member, share }) => ({
      ...member,
      sharePaise: share,
      netPaise: moneyBound(member.contributionPaise + member.personalExpensePaise - share),
    }))
    .sort((a, b) => a.memberId.localeCompare(b.memberId));
  let totalRefundPaise = 0n;
  let totalDuePaise = 0n;
  for (const { netPaise } of lines) {
    if (netPaise > 0n) totalRefundPaise += netPaise;
    else totalDuePaise -= netPaise;
  }
  return {
    lines,
    totalExpenseWeight,
    totalRefundPaise: moneyBound(totalRefundPaise),
    totalDuePaise: moneyBound(totalDuePaise),
  };
}
