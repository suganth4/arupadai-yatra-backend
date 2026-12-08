import { randomUUID } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { z } from 'zod';
import { mountSwagger } from './config/swagger.ts';
import type { Env } from './config/env.ts';
import { errorHandler } from './middleware/error.middleware.ts';
import { createApiLimiter } from './middleware/rate-limit.middleware.ts';
import { AuthService } from './modules/auth/auth.service.ts';
import { MockSmsProvider, type SmsProvider } from './modules/auth/sms.ts';
import { LocalStorage, type PrivateStorage } from './modules/receipts/storage.ts';
import { apiRouter } from './routes.ts';
import { AppError, requireValue } from './utils/appError.ts';
import type { PrismaClient } from './utils/db.ts';
import { createLogger } from './utils/logger.ts';
import { uuid } from './utils/validation.ts';

export function createApp(
  env: Env,
  db: PrismaClient,
  providers: { sms?: SmsProvider; storage?: PrivateStorage } = {},
) {
  const sms = providers.sms ?? (env.SMS_PROVIDER === 'mock' ? new MockSmsProvider() : undefined);
  const storage = providers.storage ?? (env.RECEIPT_STORAGE === 'local' ? new LocalStorage(env) : undefined);
  if (
    !sms ||
    sms.kind !== env.SMS_PROVIDER ||
    (sms.kind === 'mock' && (!env.ALLOW_MOCK_SMS || env.NODE_ENV === 'production'))
  ) {
    throw new Error('A configured SMS provider is required');
  }
  if (
    !storage ||
    storage.kind !== env.RECEIPT_STORAGE ||
    (storage.kind === 'local' && env.NODE_ENV === 'production')
  ) {
    throw new Error('A configured private receipt storage provider is required');
  }
  const app = express();
  const logger = createLogger(env);
  const auth = new AuthService(db, env, sms);
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY ? env.TRUST_PROXY.split(',').map((value) => value.trim()) : false);
  app.set('json replacer', (_key: string, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
  app.use(
    pinoHttp({
      logger,
      genReqId: () => randomUUID(),
      wrapSerializers: false,
      serializers: {
        req: (req) => ({ id: req.id, method: req.method }),
        res: (res) => ({ statusCode: res.statusCode }),
        err: (error) => ({ type: error?.name }),
      },
    }),
  );
  app.use((req, res, next) => {
    res.set('X-Request-Id', String(req.id));
    next();
  });
  app.use(helmet());
  app.use(cors({ origin: env.WEB_ORIGIN, exposedHeaders: ['Retry-After', 'X-Request-Id'] }));
  app.use(express.json({ limit: '128kb' }));

  app.get('/health', (_req, res) =>
    res.json({
      success: true,
      application: env.APP_NAME,
      version: env.APP_VERSION,
      status: 'ok',
      timestamp: new Date(),
    }),
  );
  app.get('/ready', async (_req, res) => {
    try {
      await db.$queryRaw`SELECT 1`;
      res.json({ success: true, database: 'connected' });
    } catch {
      res.status(503).json({ success: false, database: 'unavailable' });
    }
  });

  app.use(
    '/api/v1',
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    createApiLimiter(),
    apiRouter(db, env, auth, storage, logger),
  );

  if (storage instanceof LocalStorage) {
    const query = z.strictObject({ expires: z.string(), signature: z.string() });
    app.get('/private-receipts/:id', createApiLimiter(), async (req, res) => {
      const id = uuid.parse(req.params.id);
      const { expires, signature } = query.parse(req.query);
      if (!storage.validDownload(id, expires, signature))
        throw new AppError(404, 'NOT_FOUND', 'Download not found');
      const receipt = requireValue(
        await db.expenseReceipt.findFirst({
          where: { id, removedAt: null },
          select: { objectKey: true, originalName: true, mimeType: true },
        }),
        'Download not found',
      );
      let contents: Buffer;
      try {
        contents = await storage.read(receipt.objectKey);
      } catch {
        throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Receipt is unavailable');
      }
      res.set('Cache-Control', 'private, no-store');
      res.attachment(receipt.originalName).type(receipt.mimeType).send(contents);
    });
  }

  mountSwagger(app, env);
  app.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Route not found')));
  app.use(errorHandler);
  return app;
}
