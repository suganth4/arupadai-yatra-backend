import { pino } from 'pino';
import type { Env } from '../config/env.ts';

export function createLogger(env: Env) {
  return pino({ name: env.APP_NAME, level: env.LOG_LEVEL });
}
