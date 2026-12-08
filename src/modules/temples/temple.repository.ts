import type { Db } from '../../utils/db.ts';

export function activeTemples(db: Db) {
  return db.temple.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, code: true, name: true, tamilName: true, district: true, sortOrder: true },
  });
}
