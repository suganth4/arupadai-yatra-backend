import { createHash, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Logger } from 'pino';
import { AppError, conflict, invalid, requireValue } from '../../utils/appError.ts';
import type { Db } from '../../utils/db.ts';
import type { Actor } from '../auth/auth.service.ts';
import type { Operation, TripAccess } from '../trips/trip-access.ts';
import { audit } from '../trips/trip.repository.ts';
import { DOWNLOAD_SECONDS, MAX_RECEIPT_BYTES, type PrivateStorage } from './storage.ts';

const receiptSelect = {
  id: true,
  expenseId: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
} as const;

export function validateReceipt(file: Express.Multer.File | undefined) {
  if (!file) throw new AppError(400, 'INVALID_REQUEST', 'One receipt file is required');
  if (!file.size || file.size > MAX_RECEIPT_BYTES) invalid('Receipt must be no larger than 5 MiB');
  const bytes = file.buffer;
  let mimeType: string;
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) mimeType = 'image/jpeg';
  else if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    mimeType = 'image/png';
  else if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') mimeType = 'application/pdf';
  else invalid('Receipt must have a JPEG, PNG, or PDF signature');
  if (file.mimetype !== mimeType && file.mimetype !== 'application/octet-stream')
    invalid('Receipt content and media type do not match');
  const originalName =
    basename(file.originalname.replaceAll('\\', '/'))
      .replace(/[^\p{L}\p{N} ._-]/gu, '_')
      .trim()
      .slice(0, 180)
      .replace(/^\.+/, '') || 'receipt';
  return {
    mimeType,
    originalName,
    contents: bytes,
    sizeBytes: BigInt(file.size),
    hash: createHash('sha256').update(bytes).digest('hex'),
  };
}

export class ReceiptsService {
  constructor(
    private readonly access: TripAccess,
    private readonly storage: PrivateStorage,
    private readonly logger: Logger,
  ) {}

  list(actor: Actor, tripId: string, expenseId: string) {
    return this.access.read(actor, tripId, false, async ({ db }) => {
      await expenseForReceipt(db, tripId, expenseId);
      return db.expenseReceipt.findMany({
        where: { tripId, expenseId, removedAt: null },
        select: receiptSelect,
      });
    });
  }

  async upload(
    actor: Actor,
    tripId: string,
    expenseId: string,
    op: Operation,
    file: ReturnType<typeof validateReceipt>,
  ) {
    const attempted = new Set<string>();
    try {
      return await this.access.write(actor, tripId, op, async ({ db }) => {
        const expense = await expenseForReceipt(db, tripId, expenseId);
        if (expense.voidedAt) conflict('Receipts cannot be added to a voided expense');
        if (
          await db.expenseReceipt.findFirst({
            where: { tripId, expenseId, removedAt: null },
            select: { id: true },
          })
        ) {
          conflict('The expense already has an active receipt');
        }
        const objectKey = randomUUID();
        attempted.add(objectKey);
        try {
          await this.storage.put(objectKey, file.contents, file.mimeType);
        } catch {
          throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Unable to store receipt');
        }
        const row = await db.expenseReceipt.create({
          data: {
            tripId,
            expenseId,
            objectKey,
            originalName: file.originalName,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            uploadedByUserId: actor.id,
          },
          select: receiptSelect,
        });
        await audit(db, {
          tripId,
          actorUserId: actor.id,
          action: 'UPLOAD',
          entityType: 'ExpenseReceipt',
          entityId: row.id,
          after: row,
        });
        return row;
      });
    } finally {
      for (const objectKey of attempted) {
        try {
          const persisted = await this.access.db.expenseReceipt.findUnique({
            where: { objectKey },
            select: { id: true },
          });
          if (!persisted) await this.storage.delete(objectKey);
        } catch {
          this.logger.warn({ objectKey }, 'Receipt object reconciliation required');
        }
      }
    }
  }

  async download(actor: Actor, tripId: string, expenseId: string, receiptId: string) {
    const row = await this.access.read(actor, tripId, false, async ({ db }) =>
      requireValue(
        await db.expenseReceipt.findFirst({
          where: { tripId, expenseId, id: receiptId, removedAt: null },
          select: { id: true, objectKey: true, originalName: true, mimeType: true },
        }),
        'Receipt not found',
      ),
    );
    const expiresAt = new Date(Date.now() + DOWNLOAD_SECONDS * 1000);
    try {
      return { url: await this.storage.signDownload(row, expiresAt), expiresAt };
    } catch {
      throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Unable to sign receipt download');
    }
  }

  remove(actor: Actor, tripId: string, expenseId: string, receiptId: string, op: Operation, reason: string) {
    return this.access.write(actor, tripId, op, async ({ db }) => {
      const before = requireValue(
        await db.expenseReceipt.findFirst({
          where: { tripId, expenseId, id: receiptId, removedAt: null },
          select: receiptSelect,
        }),
        'Receipt not found',
      );
      await db.expenseReceipt.update({ where: { id: receiptId }, data: { removedAt: new Date() } });
      await audit(db, {
        tripId,
        actorUserId: actor.id,
        action: 'REMOVE',
        entityType: 'ExpenseReceipt',
        entityId: receiptId,
        before,
        after: { reason },
      });
      return { ok: true };
    });
  }
}

function expenseForReceipt(db: Db, tripId: string, id: string) {
  return db.expense
    .findFirst({ where: { tripId, id }, select: { voidedAt: true } })
    .then((row) => requireValue(row, 'Expense not found'));
}

export async function cleanRemovedReceipts(db: Db, storage: PrivateStorage, limit = 100) {
  const receipts = await db.expenseReceipt.findMany({
    where: { removedAt: { not: null }, objectDeletedAt: null },
    select: { id: true, objectKey: true },
    orderBy: { removedAt: 'asc' },
    take: limit,
  });
  let deleted = 0;
  let failed = 0;
  for (const receipt of receipts) {
    try {
      await storage.delete(receipt.objectKey);
      await db.expenseReceipt.updateMany({
        where: { id: receipt.id, objectDeletedAt: null },
        data: { objectDeletedAt: new Date() },
      });
      deleted++;
    } catch {
      failed++;
    }
  }
  return { deleted, failed };
}
