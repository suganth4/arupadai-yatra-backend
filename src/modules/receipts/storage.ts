import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Env } from '../../config/env.ts';
import { digest, sameDigest } from '../../utils/security.ts';
import { uuid } from '../../utils/validation.ts';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const DOWNLOAD_SECONDS = 60;

export interface PrivateStorage {
  readonly kind: 'local' | 'external';
  put(objectKey: string, content: Buffer, mimeType: string): Promise<void>;
  delete(objectKey: string): Promise<void>;
  signDownload(
    object: { id: string; objectKey: string; originalName: string; mimeType: string },
    expiresAt: Date,
  ): Promise<string>;
}

export class LocalStorage implements PrivateStorage {
  readonly kind = 'local';
  private readonly directory: string;
  private readonly origin: string;

  constructor(private readonly env: Env) {
    this.directory = resolve(env.RECEIPT_LOCAL_DIR);
    this.origin = env.RECEIPT_DOWNLOAD_ORIGIN ?? `http://localhost:${env.PORT}`;
  }

  private path(objectKey: string) {
    return resolve(this.directory, uuid.parse(objectKey));
  }

  async put(objectKey: string, content: Buffer) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(this.path(objectKey), content, { flag: 'wx', mode: 0o600 });
  }

  async read(objectKey: string) {
    return readFile(this.path(objectKey));
  }

  async delete(objectKey: string) {
    try {
      await unlink(this.path(objectKey));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private signature(receiptId: string, unixExpiry: string) {
    return digest(this.env.TOKEN_HMAC_SECRET, 'receipt-download', receiptId, unixExpiry);
  }

  async signDownload({ id }: { id: string }, expiresAt: Date) {
    const url = new URL(`/private-receipts/${id}`, this.origin);
    const seconds = String(Math.ceil(expiresAt.getTime() / 1000));
    url.searchParams.set('expires', seconds);
    url.searchParams.set('signature', this.signature(id, seconds));
    return url.href;
  }

  validDownload(receiptId: string, unixExpiry: string, signature: string) {
    return (
      /^\d{10}$/.test(unixExpiry) &&
      Number(unixExpiry) * 1000 > Date.now() &&
      /^[a-f0-9]{64}$/.test(signature) &&
      sameDigest(signature, this.signature(receiptId, unixExpiry))
    );
  }
}
