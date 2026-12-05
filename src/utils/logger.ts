import { pino } from 'pino';

import { env } from 'prisma/config'

export const logger = pino({
  name: env('APP_NAME'),

  level: env('LOG_LEVEL'),

  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
    ],
    censor: '[REDACTED]',
  },
});