import { z } from 'zod';
import { AppError, conflict, invalid } from './appError.ts';

export const MAX_PAISE = 9223372036854775807n;
export const uuid = z.uuid().transform((value) => value.toLowerCase());
export const title = z.string().trim().min(1).max(200);
export const notes = z.string().max(2000).nullable().optional();
export const version = z.number().int().min(1).max(2147483647);
export const date = z.iso.date().transform((value) => new Date(`${value}T00:00:00.000Z`));
export const timestamp = z.iso
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value));
export const phone = z
  .string()
  .trim()
  .transform((value) => {
    if (/^\d{10}$/.test(value)) return `+91${value}`;
    if (/^91\d{10}$/.test(value)) return `+${value}`;
    return value;
  })
  .pipe(z.string().regex(/^\+91[0-9]{10}$/));
export const paise = (positive = false) =>
  z
    .string()
    .regex(positive ? /^[1-9][0-9]{0,18}$/ : /^(0|[1-9][0-9]{0,18})$/)
    .transform((value) => moneyBound(BigInt(value)));
export const paymentMethod = z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CARD']);
export const voidBody = z.strictObject({ expectedVersion: version, reason: title });
export const reasonBody = z.strictObject({ reason: title });
export const pageQuery = z.strictObject({
  cursor: uuid.optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .optional(),
});

export function moneyBound(value: bigint): bigint {
  if (value > MAX_PAISE || value < -MAX_PAISE) invalid('Amount exceeds the supported paise range');
  return value;
}

export function parseJson<T>(schema: z.ZodType<T>, content: unknown): T {
  if (content === undefined) throw new AppError(400, 'INVALID_REQUEST', 'A JSON body is required');
  return schema.parse(content);
}

export function checkVersion(row: { version: number }, expected: number) {
  if (row.version !== expected) conflict('The record has changed', 'STALE_VERSION');
}
