import { rateLimit } from 'express-rate-limit';
import { AppError } from '../utils/appError.ts';

export const createApiLimiter = () =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many requests')),
  });
