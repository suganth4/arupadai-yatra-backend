import { readEnv } from '../src/config/env.ts';
import { createDatabase } from '../src/config/database.ts';
import { cleanRemovedReceipts } from '../src/modules/receipts/receipts.service.ts';
import { LocalStorage } from '../src/modules/receipts/storage.ts';

const env = readEnv();
if (env.RECEIPT_STORAGE !== 'local')
  throw new Error('Run cleanRemovedReceipts with the configured external storage adapter');
const db = createDatabase(env.DATABASE_URL);
try {
  const result = await cleanRemovedReceipts(db, new LocalStorage(env));
  console.log(result);
  if (result.failed) process.exitCode = 1;
} finally {
  await db.$disconnect();
}
