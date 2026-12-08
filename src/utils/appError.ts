export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export function requireValue<T>(value: T | null | undefined, message = 'Resource not found'): T {
  if (value == null) throw new AppError(404, 'NOT_FOUND', message);
  return value;
}

export function conflict(message: string, code = 'CONFLICT'): never {
  throw new AppError(409, code, message);
}

export function invalid(message: string): never {
  throw new AppError(422, 'INVALID_INPUT', message);
}

export function unauthorized(): never {
  throw new AppError(401, 'UNAUTHORIZED', 'Valid credentials are required');
}
