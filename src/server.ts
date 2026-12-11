import { createApp } from './app.ts';
import { createDatabase } from './config/database.ts';
import { readEnv } from './config/env.ts';
import { createLogger } from './utils/logger.ts';

const env = readEnv();
const logger = createLogger(env);
const db = createDatabase(env.DATABASE_URL, env.DATABASE_MAX_CONNECTIONS);
const app = createApp(env, db);
const server = app.listen(env.PORT, env.HOST, () =>
  logger.info({ port: env.PORT, host: env.HOST }, 'API listening'),
);

server.once('error', async (error) => {
  logger.error({ code: (error as NodeJS.ErrnoException).code }, 'Could not start the server');
  await db.$disconnect();
  process.exitCode = 1;
});

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => server.closeAllConnections(), 10_000);
  deadline.unref();
  server.close(async (error) => {
    clearTimeout(deadline);
    try {
      await db.$disconnect();
    } finally {
      if (error) process.exitCode = 1;
    }
  });
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
