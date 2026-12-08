import { z } from 'zod';
import { date, notes, paise, phone, title, uuid, version } from '../../utils/validation.ts';

const tripSettings = z.strictObject({
  name: title,
  startPlace: title,
  startDate: date,
  endDate: date,
  defaultTargetPaise: paise(),
  childDefaultTargetPaise: paise(),
  vehicle: title.nullable().optional(),
  driverDetails: notes,
});

export const createTripBody = tripSettings.extend({ organizerParticipates: z.boolean() });
export const editTripBody = tripSettings.partial().extend({ expectedVersion: version });
export const joinTripBody = z.strictObject({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{6,16}$/),
  confirmNew: z.boolean().optional(),
});

export const addMemberBody = z.strictObject({
  name: title,
  participantType: z.enum(['ADULT', 'CHILD']),
  contactPhone: phone.nullable().optional(),
  guardianMemberId: uuid.nullable().optional(),
  targetPaise: paise().optional(),
});
export const editMemberBody = addMemberBody.partial().extend({ expectedVersion: version });
export const issueLinkBody = z.strictObject({ intendedMobileNumber: phone });
export const useLinkBody = z.strictObject({ linkCode: z.string().min(1).max(4096) });
