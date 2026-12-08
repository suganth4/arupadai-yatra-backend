import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';

export type Db = Prisma.TransactionClient;
export { type PrismaClient };

export async function transaction<T>(db: PrismaClient, work: (tx: Db) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(work, { maxWait: 5000, timeout: 12000 });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2034' || attempt === 3) throw error;
    }
  }
}

export function snapshot<T>(db: PrismaClient, work: (tx: Db) => Promise<T>) {
  return db.$transaction(work, { isolationLevel: 'RepeatableRead' });
}

export async function lockKey(db: Db, namespace: string, key: string) {
  await db.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${namespace + ':' + key}, 0))`;
}

export function pagination({ cursor, limit = 20 }: { cursor?: string; limit?: number }) {
  return {
    limit,
    where: cursor ? { id: { gt: cursor } } : {},
    orderBy: { id: 'asc' } as const,
    take: limit + 1,
  };
}

export function page<T extends { id: string }, U>(rows: T[], limit: number, map: (row: T) => U) {
  const visible = rows.slice(0, limit);
  return { items: visible.map(map), nextCursor: rows.length > limit ? visible.at(-1)!.id : null };
}
