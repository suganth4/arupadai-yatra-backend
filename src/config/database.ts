import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';

export function createDatabase(connectionString: string, maxConnections = 5) {
  const adapter = new PrismaPg({ connectionString, max: maxConnections, connectionTimeoutMillis: 5000 });
  return new PrismaClient({ adapter });
}
