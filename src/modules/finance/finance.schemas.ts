import { z } from 'zod';
import {
  date,
  notes,
  paise,
  paymentMethod,
  timestamp,
  title,
  uuid,
  version,
} from '../../utils/validation.ts';

export const createCollectionBody = z.strictObject({
  memberId: uuid,
  paidByMemberId: uuid.nullable().optional(),
  amountPaise: paise(true),
  paidOn: date,
  method: paymentMethod,
  reference: notes,
});
export const editCollectionBody = createCollectionBody
  .omit({ memberId: true })
  .partial()
  .extend({ expectedVersion: version });

export const createExpenseBody = z.strictObject({
  categoryId: uuid,
  title,
  place: title,
  amountPaise: paise(true),
  expenseAt: timestamp,
  fundingSource: z.enum(['GROUP_FUNDS', 'MEMBER_FUNDS']),
  payerMemberId: uuid.nullable().optional(),
  method: paymentMethod,
  notes,
});
export const editExpenseBody = createExpenseBody.partial().extend({ expectedVersion: version });
