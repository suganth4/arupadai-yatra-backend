import type { Response } from 'express';

export function jsonValue(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    typeof field === 'bigint' ? field.toString() : field,
  );
}

export function sendSuccess(res: Response, statusCode: number, data: unknown) {
  return res.status(statusCode).json({ success: true, data });
}
