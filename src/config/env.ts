import 'dotenv/config';
import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((value) => value === 'true');
const origin = z.url().refine((value) => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
}, 'Use an HTTP(S) origin with no path or trailing slash');
const secret = z.string().min(32);
const postgres = z.url().refine((value) => /^postgres(?:ql)?:\/\//.test(value), 'Use a PostgreSQL URL');
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: postgres,
    DIRECT_URL: postgres,
    DATABASE_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(5),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    WEB_ORIGIN: origin,
    INVITE_WEB_ORIGIN: origin,
    APP_NAME: z.string().default('Arupadai Yatra API'),
    APP_VERSION: z.string().default('1.0.0'),
    LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
    JWT_SECRET: secret,
    JWT_ISSUER: z.string().min(1).default('arupadai-yatra'),
    JWT_AUDIENCE: z.string().min(1).default('arupadai-yatra-client'),
    OTP_HMAC_SECRET: secret,
    TOKEN_HMAC_SECRET: secret,
    SMS_PROVIDER: z.enum(['mock', 'external']),
    ALLOW_MOCK_SMS: bool.optional(),
    DEV_LOGIN_OTP: z.string().regex(/^[0-9]{6}$/).optional(),
    SMS_GLOBAL_HOURLY_LIMIT: z.coerce.number().int().min(1).max(100000).default(100),
    TRUST_PROXY: z.string().optional(),
    SWAGGER_ENABLED: bool.optional(),
    RECEIPT_STORAGE: z.enum(['local', 'external']),
    RECEIPT_LOCAL_DIR: z.string().min(1).default('.local/receipts'),
    RECEIPT_DOWNLOAD_ORIGIN: origin.optional(),
  })
  .superRefine((env, ctx) => {
    if (new Set([env.JWT_SECRET, env.OTP_HMAC_SECRET, env.TOKEN_HMAC_SECRET]).size !== 3) {
      ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'Use independent secrets' });
    }
    if (env.SMS_PROVIDER === 'mock' && (!env.ALLOW_MOCK_SMS || env.NODE_ENV === 'production')) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_PROVIDER'],
        message: 'Mock SMS requires explicit non-production enablement',
      });
    }
    if (env.DEV_LOGIN_OTP) {
      const db = URL.parse(env.DATABASE_URL);
      if (
        env.NODE_ENV !== 'development' ||
        env.SMS_PROVIDER !== 'mock' ||
        !db ||
        !loopbackHosts.has(db.hostname) ||
        db.searchParams.has('host')
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['DEV_LOGIN_OTP'],
          message: 'A dummy login code requires development mode, mock SMS, and local PostgreSQL',
        });
      }
    }
    if (env.NODE_ENV === 'production' && !env.INVITE_WEB_ORIGIN.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['INVITE_WEB_ORIGIN'],
        message: 'Production invitations require HTTPS',
      });
    }
    if (env.NODE_ENV === 'production' && env.RECEIPT_STORAGE === 'local') {
      ctx.addIssue({
        code: 'custom',
        path: ['RECEIPT_STORAGE'],
        message: 'Production requires private external storage',
      });
    }
  });

export type Env = z.infer<typeof schema>;

export function readEnv(values: NodeJS.ProcessEnv = process.env): Env {
  const result = schema.safeParse(values);
  if (!result.success) {
    throw new Error(
      result.error.issues.map((issue) => `${issue.path.join('.')} — ${issue.message}`).join('\n'),
    );
  }
  return result.data;
}
