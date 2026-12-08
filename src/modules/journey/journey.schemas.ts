import { z } from 'zod';
import { notes, timestamp, title, version } from '../../utils/validation.ts';

export const updateVisitBody = z.strictObject({
  status: z.enum(['UPCOMING', 'ARRIVED', 'COMPLETED', 'SKIPPED']),
  visitAt: timestamp.nullable().optional(),
  notes,
  expectedVersion: version,
});
export const createStopBody = z.strictObject({
  place: title,
  stopType: z.enum([
    'JOURNEY_STARTED',
    'FOOD_STOP',
    'FUEL_STOP',
    'TOLL_GATE',
    'PARKING',
    'REST_STOP',
    'ACCOMMODATION',
    'OTHER',
  ]),
  stoppedAt: timestamp,
  notes,
});
export const editStopBody = createStopBody.partial().extend({ expectedVersion: version });
