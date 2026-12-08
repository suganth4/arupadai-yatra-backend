import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/appError.ts';

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) return next(error);
  const cause = error as { code?: string; type?: string; name?: string };
  let response = error instanceof AppError ? error : undefined;
  if (error instanceof ZodError) {
    response = new AppError(400, 'INVALID_REQUEST', 'Request validation failed', {
      issues: error.issues.map((issue) => ({ path: issue.path, code: issue.code })),
    });
  }
  if (
    cause?.type === 'entity.parse.failed' ||
    cause?.type === 'entity.too.large' ||
    cause?.type === 'encoding.unsupported' ||
    cause?.type === 'charset.unsupported' ||
    cause?.name === 'MulterError' ||
    error instanceof URIError
  ) {
    response = new AppError(400, 'INVALID_REQUEST', 'Invalid request body or upload');
  }
  if (cause?.code === 'P2002') response = new AppError(409, 'CONFLICT', 'A record already exists');
  if (
    cause?.code &&
    [
      'P1001',
      'P1002',
      'P1008',
      'P1017',
      'P2024',
      'P2028',
      'P2034',
      'P6004',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EHOSTUNREACH',
    ].includes(cause.code)
  ) {
    response = new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'A required service is unavailable');
  }
  if (!response) {
    req.log.error({ errorType: cause?.name, errorCode: cause?.code }, 'Request failed');
    response = new AppError(500, 'INTERNAL_SERVER_ERROR', 'Internal server error');
  }
  if (response.retryAfter) res.setHeader('Retry-After', response.retryAfter);
  res.status(response.statusCode).json({
    success: false,
    error: {
      code: response.code,
      message: response.message,
      requestId: String(req.id),
      ...(response.details ? { details: response.details } : {}),
    },
  });
};
