import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export type OperationSpec = {
  operationId: string;
  description: string;
  security: Record<string, string[]>[];
  parameters?: { name: string; in: string; schema: Record<string, unknown> }[];
  requestBody?: { content: Record<string, { schema: Record<string, unknown> }> };
  responses: Record<string, { content?: Record<string, { schema: Record<string, unknown> }> }>;
};
type HttpMethod = 'get' | 'post' | 'patch';
type ApiDocument = {
  paths: Record<string, Partial<Record<HttpMethod, OperationSpec>>>;
  components: { schemas: Record<string, Record<string, unknown>> };
};

export const apiDocument = parse(readFileSync(resolve('docs/openapi.yaml'), 'utf8'), {
  maxAliasCount: 100_000,
}) as ApiDocument;
export const apiOperations = new Map(
  Object.entries(apiDocument.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(
      ([method, spec]) => [spec.operationId, { method: method as HttpMethod, path, spec }] as const,
    ),
  ),
);
