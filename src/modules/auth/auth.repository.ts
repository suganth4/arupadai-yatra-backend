import { randomUUID } from 'node:crypto';
import type { RateLimitScope } from '../../generated/prisma/client.ts';
import type { Db } from '../../utils/db.ts';

export async function takeQuota(db: Db, scope: RateLimitScope, keyHash: string, now: Date, seconds: number, max: number) {
  const windowStart = new Date(Math.floor(now.getTime() / (seconds * 1000)) * seconds * 1000);
  const rows = await db.$queryRaw<{ attempt_count: number }[]>`
    INSERT INTO auth_rate_limits (id, scope, key_hash, window_start, attempt_count, updated_at)
    VALUES (${randomUUID()}::uuid, ${scope}::"RateLimitScope", ${keyHash}, ${windowStart}, 1, ${now})
    ON CONFLICT (scope, key_hash, window_start) DO UPDATE
      SET attempt_count = auth_rate_limits.attempt_count + 1, updated_at = EXCLUDED.updated_at
      WHERE auth_rate_limits.attempt_count < ${max}
    RETURNING attempt_count
  `;
  return rows.length ? 0 : Math.ceil((windowStart.getTime() + seconds * 1000 - now.getTime()) / 1000);
}

export async function lockChallenge(db: Db, id: string) {
  await db.$queryRaw`SELECT id FROM otp_challenges WHERE id = ${id}::uuid FOR UPDATE`;
  return db.otpChallenge.findUnique({ where: { id } });
}

export const userSelect = {
  id: true, displayName: true, mobileNumber: true, locale: true, phoneVerifiedAt: true,
} as const;
