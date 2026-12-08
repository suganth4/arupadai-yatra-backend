import { describe, expect, it } from 'vitest';
import { allocateExpenses, type AllocationMember } from '../src/modules/settlement/allocation.ts';
import { MAX_PAISE } from '../src/utils/validation.ts';

function participant(index: number, child = false, paid = 0n, personal = 0n): AllocationMember {
  return {
    memberId: `00000000-0000-4000-8000-00000000000${index}`,
    name: String(index),
    participantType: child ? 'CHILD' : 'ADULT',
    expenseWeight: child ? 1 : 2,
    contributionPaise: paid,
    personalExpensePaise: personal,
  };
}

describe('weighted allocation', () => {
  it('distributes remainders by descending weight remainder and ascending UUID', () => {
    const { lines, totalExpenseWeight } = allocateExpenses(100n, [
      participant(4),
      participant(2),
      participant(3, true),
      participant(1),
    ]);
    expect(totalExpenseWeight).toBe(7);
    expect(lines.map((row) => row.sharePaise)).toEqual([29n, 29n, 14n, 28n]);
    expect(lines.reduce((total, row) => total + row.sharePaise, 0n)).toBe(100n);
  });

  it.each([
    [10000n, 0n, [2000n, 2000n, 1000n, 2000n], 7000n, 0n],
    [5000n, 0n, [2000n, 2000n, 1000n, -3000n], 5000n, 3000n],
    [10000n, 5000n, [7000n, 2000n, 1000n, 2000n], 12000n, 0n],
  ] as const)('reconciles the family fixtures', (lastPaid, personal, nets, refunds, dues) => {
    const result = allocateExpenses(28000n, [
      participant(1, false, 10000n, personal),
      participant(2, false, 10000n),
      participant(3, true, 5000n),
      participant(4, false, lastPaid),
    ]);
    expect(result.lines.map((line) => line.netPaise)).toEqual(nets);
    expect(result.totalRefundPaise).toBe(refunds);
    expect(result.totalDuePaise).toBe(dues);
  });

  it('allocates exact signed 64-bit amounts and rejects an overflowing aggregate', () => {
    const result = allocateExpenses(MAX_PAISE, [participant(1), participant(2, true)]);
    expect(result.lines.reduce((total, row) => total + row.sharePaise, 0n)).toBe(MAX_PAISE);
    expect(() => allocateExpenses(0n, [participant(1, false, MAX_PAISE), participant(2, false, 1n)])).toThrow(
      'supported paise',
    );
    expect(() => allocateExpenses(0n, [])).toThrow('eligible participants');
  });
});
