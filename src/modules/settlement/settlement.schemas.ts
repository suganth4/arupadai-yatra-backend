import { z } from 'zod';
import { notes, paise, paymentMethod, timestamp, uuid } from '../../utils/validation.ts';

export const finalizeBody = z.strictObject({ expectedFinanceRevision: paise() });
export const movementBody = z.strictObject({
  counterpartyMemberId: uuid,
  direction: z.enum(['DUE_RECEIVED', 'REFUND_PAID']),
  amountPaise: paise(true),
  method: paymentMethod,
  paidAt: timestamp,
  reference: notes,
});
