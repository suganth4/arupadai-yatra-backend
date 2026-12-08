import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { jsonValue } from './sendSuccess.ts';

export const opaqueToken = () => randomBytes(32).toString('base64url');

export function digest(secret: string, purpose: string, ...values: string[]) {
  return createHmac('sha256', secret)
    .update(JSON.stringify([purpose, ...values]))
    .digest('hex');
}

export function sameDigest(left: string, right: string) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function canonical(value: unknown): string {
  return jsonValue(
    JSON.parse(jsonValue(value), (_key, field: unknown) => {
      if (field === null || typeof field !== 'object' || Array.isArray(field)) return field;
      return Object.fromEntries(Object.entries(field).sort(([a], [b]) => a.localeCompare(b)));
    }),
  );
}
