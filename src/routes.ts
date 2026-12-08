import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Logger } from 'pino';
import type { Env } from './config/env.ts';
import { apiOperations } from './config/openapi.ts';
import { AuthService, userDto, type Actor } from './modules/auth/auth.service.ts';
import {
  createCollectionBody,
  createExpenseBody,
  editCollectionBody,
  editExpenseBody,
} from './modules/finance/finance.schemas.ts';
import { FinanceService } from './modules/finance/finance.service.ts';
import { createStopBody, editStopBody, updateVisitBody } from './modules/journey/journey.schemas.ts';
import { JourneyService } from './modules/journey/journey.service.ts';
import { ReceiptsService, validateReceipt } from './modules/receipts/receipts.service.ts';
import { MAX_RECEIPT_BYTES, type PrivateStorage } from './modules/receipts/storage.ts';
import { ReportsService } from './modules/reports/reports.service.ts';
import { finalizeBody, movementBody } from './modules/settlement/settlement.schemas.ts';
import { SettlementService } from './modules/settlement/settlement.service.ts';
import { activeTemples } from './modules/temples/temple.repository.ts';
import { TripAccess, type Operation } from './modules/trips/trip-access.ts';
import {
  addMemberBody,
  createTripBody,
  editMemberBody,
  editTripBody,
  issueLinkBody,
  joinTripBody,
  useLinkBody,
} from './modules/trips/trip.schemas.ts';
import { TripService } from './modules/trips/trip.service.ts';
import type { PrismaClient } from './utils/db.ts';
import { sendSuccess } from './utils/sendSuccess.ts';
import { pageQuery, parseJson, phone, reasonBody, title, uuid, voidBody } from './utils/validation.ts';

type Context = {
  actor: Actor;
  ids: Record<string, string>;
  ip: string;
  device?: string;
  query: z.infer<typeof pageQuery>;
  file?: Express.Multer.File;
  op: Operation;
};
const token = z.string().min(1).max(4096);
const locale = z.enum(['en', 'ta']);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RECEIPT_BYTES + 1, files: 1, fields: 0, parts: 2 },
}).single('file');

export function apiRouter(
  db: PrismaClient,
  env: Env,
  auth: AuthService,
  storage: PrivateStorage,
  logger: Logger,
) {
  const router = Router();
  const access = new TripAccess(db, auth, env);
  const trips = new TripService(access, env, auth);
  const finance = new FinanceService(access);
  const journey = new JourneyService(access);
  const receipts = new ReceiptsService(access, storage, logger);
  const settlement = new SettlementService(access);
  const reports = new ReportsService(access);
  const registered = new Set(['health', 'ready']);

  function register<B>(
    name: string,
    schema: z.ZodType<B> | null,
    handler: (ctx: Context, body: B) => unknown,
    options: { file?: boolean; paginated?: boolean } = {},
  ) {
    const entry = apiOperations.get(name);
    if (!entry || registered.has(name)) throw new Error(`Invalid API registration for ${name}`);
    registered.add(name);
    const { method, path, spec } = entry;
    const success = Number(Object.keys(spec.responses).find((status) => status.startsWith('2')));
    const protectedRoute = spec.security.length > 0;
    if (Boolean(spec.requestBody) !== Boolean(schema || options.file))
      throw new Error(`Body validator mismatch for ${name}`);
    const authenticate: RequestHandler = async (req, res, next) => {
      if (protectedRoute) res.locals.actor = await auth.authenticate(req.get('Authorization'));
      if (options.file) await access.member(db, uuid.parse(req.params.tripId), res.locals.actor.id, true);
      next();
    };

    router[method](
      path.replace(/\{(\w+)\}/g, ':$1'),
      authenticate,
      ...(options.file ? [upload] : []),
      async (req, res) => {
        // Public handlers do not access the authenticated actor.
        const actor: Actor = res.locals.actor;
        const ids = z.record(z.string(), uuid).parse(req.params);
        if (!schema && !options.file && req.body !== undefined) z.strictObject({}).parse(req.body);
        const body = schema ? parseJson(schema, req.body) : (undefined as B);
        const key = spec.parameters?.some(
          (parameter) => parameter.in === 'header' && parameter.name === 'Idempotency-Key',
        )
          ? uuid.parse(req.get('Idempotency-Key'))
          : undefined;
        const query = options.paginated ? pageQuery.parse(req.query) : z.strictObject({}).parse(req.query);
        const clientDevice = req.get('X-Device-Id');
        const device =
          clientDevice && /^[A-Za-z0-9_.-]{1,128}$/.test(clientDevice) ? clientDevice : undefined;
        const context: Context = {
          actor,
          ids,
          query,
          device,
          ip: req.ip ?? req.socket.remoteAddress ?? 'unknown',
          file: req.file,
          op: { name, key, status: success, input: { ids, body: body ?? null } },
        };
        const data = await handler(context, body);
        sendSuccess(res, success, data);
      },
    );
  }

  register('requestOtp', z.strictObject({ mobileNumber: phone }), ({ ip, device }, body) =>
    auth.requestOtp(body.mobileNumber, ip, device),
  );
  register(
    'verifyOtp',
    z.strictObject({ challengeId: uuid, otp: z.string().regex(/^[0-9]{6}$/) }),
    ({ ip }, body) => auth.verifyOtp(body.challengeId, body.otp, ip),
  );
  register(
    'completeProfile',
    z.strictObject({ registrationToken: token, displayName: title, locale: locale.optional() }),
    ({ ip }, body) => auth.register(body, ip),
  );
  register('refreshSession', z.strictObject({ refreshToken: token }), ({ ip }, body) =>
    auth.refresh(body.refreshToken, ip),
  );
  register('logout', null, ({ actor }) => auth.logout(actor));
  register('getMe', null, ({ actor }) => userDto(actor));
  register(
    'updateMe',
    z.strictObject({ displayName: title.optional(), locale: locale.optional() }),
    ({ actor }, body) => auth.updateProfile(actor, body),
  );
  register('myTrips', null, ({ actor, query }) => trips.mine(actor, query), { paginated: true });

  register('createTrip', createTripBody, ({ actor, op }, body) => trips.create(actor, op, body));
  register('getTrip', null, ({ actor, ids }) => trips.get(actor, ids.tripId));
  register('updateTrip', editTripBody, ({ actor, ids, op }, body) => trips.edit(actor, ids.tripId, op, body));
  register('getInvitation', null, ({ actor, ids }) => trips.invitation(actor, ids.tripId));
  register('rotateInvitation', null, ({ actor, ids, op }) => trips.rotate(actor, ids.tripId, op));
  register('joinTrip', joinTripBody, ({ actor, ip, op }, body) => trips.join(actor, op, body, ip));
  register('listMembers', null, ({ actor, ids, query }) => trips.members(actor, ids.tripId, query), {
    paginated: true,
  });
  register('addMember', addMemberBody, ({ actor, ids, op }, body) =>
    trips.addMember(actor, ids.tripId, op, body),
  );
  register('editMember', editMemberBody, ({ actor, ids, op }, body) =>
    trips.editMember(actor, ids.tripId, ids.memberId, op, body),
  );
  register('removeMember', voidBody, ({ actor, ids, op }, body) =>
    trips.removeMember(actor, ids.tripId, ids.memberId, op, body),
  );
  register('issueLinkCode', issueLinkBody, ({ actor, ids, op }, body) =>
    trips.issueLink(actor, ids.tripId, ids.memberId, op, body.intendedMobileNumber),
  );
  register('linkMember', useLinkBody, ({ actor, ids, op }, body) =>
    trips.useLink(actor, ids.tripId, op, body.linkCode),
  );
  register('myFamily', null, ({ actor, ids }) => trips.family(actor, ids.tripId));
  register('tripSummary', null, ({ actor, ids }) => reports.summary(actor, ids.tripId));

  register(
    'listCollections',
    null,
    ({ actor, ids, query }) => finance.collections(actor, ids.tripId, query),
    { paginated: true },
  );
  register('createCollection', createCollectionBody, ({ actor, ids, op }, body) =>
    finance.createCollection(actor, ids.tripId, op, body),
  );
  register('editCollection', editCollectionBody, ({ actor, ids, op }, body) =>
    finance.editCollection(actor, ids.tripId, ids.collectionId, op, body),
  );
  register('voidCollection', voidBody, ({ actor, ids, op }, body) =>
    finance.voidCollection(actor, ids.tripId, ids.collectionId, op, body),
  );
  register('listCategories', null, () => finance.categories());
  register('listExpenses', null, ({ actor, ids, query }) => finance.expenses(actor, ids.tripId, query), {
    paginated: true,
  });
  register('createExpense', createExpenseBody, ({ actor, ids, op }, body) =>
    finance.createExpense(actor, ids.tripId, op, body),
  );
  register('editExpense', editExpenseBody, ({ actor, ids, op }, body) =>
    finance.editExpense(actor, ids.tripId, ids.expenseId, op, body),
  );
  register('voidExpense', voidBody, ({ actor, ids, op }, body) =>
    finance.voidExpense(actor, ids.tripId, ids.expenseId, op, body),
  );
  register('listReceipts', null, ({ actor, ids }) => receipts.list(actor, ids.tripId, ids.expenseId));
  register(
    'uploadReceipt',
    null,
    ({ actor, ids, op, file }) => {
      const validated = validateReceipt(file);
      return receipts.upload(
        actor,
        ids.tripId,
        ids.expenseId,
        {
          ...op,
          input: {
            ids,
            hash: validated.hash,
            originalName: validated.originalName,
            mimeType: validated.mimeType,
          },
        },
        validated,
      );
    },
    { file: true },
  );
  register('downloadReceipt', null, ({ actor, ids }) =>
    receipts.download(actor, ids.tripId, ids.expenseId, ids.receiptId),
  );
  register('removeReceipt', reasonBody, ({ actor, ids, op }, body) =>
    receipts.remove(actor, ids.tripId, ids.expenseId, ids.receiptId, op, body.reason),
  );

  register('listTemples', null, () => activeTemples(db));
  register('listVisits', null, ({ actor, ids }) => journey.visits(actor, ids.tripId));
  register('updateVisit', updateVisitBody, ({ actor, ids, op }, body) =>
    journey.updateVisit(actor, ids.tripId, ids.visitId, op, body),
  );
  register('listStops', null, ({ actor, ids, query }) => journey.stops(actor, ids.tripId, query), {
    paginated: true,
  });
  register('createStop', createStopBody, ({ actor, ids, op }, body) =>
    journey.createStop(actor, ids.tripId, op, body),
  );
  register('editStop', editStopBody, ({ actor, ids, op }, body) =>
    journey.editStop(actor, ids.tripId, ids.stopId, op, body),
  );

  register('previewSettlement', null, ({ actor, ids }) => settlement.preview(actor, ids.tripId));
  register('finalizeSettlement', finalizeBody, ({ actor, ids, op }, body) =>
    settlement.finalize(actor, ids.tripId, op, body.expectedFinanceRevision),
  );
  register('getSettlement', null, ({ actor, ids }) => settlement.get(actor, ids.tripId));
  register('recordMovement', movementBody, ({ actor, ids, op }, body) =>
    settlement.record(actor, ids.tripId, ids.settlementId, op, body),
  );
  register('voidMovement', reasonBody, ({ actor, ids, op }, body) =>
    settlement.void(actor, ids.tripId, ids.transactionId, op, body.reason),
  );
  register('closeTrip', null, ({ actor, ids, op }) => settlement.close(actor, ids.tripId, op));
  register('financialReport', null, ({ actor, ids }) => reports.report(actor, ids.tripId));
  register('listAudit', null, ({ actor, ids, query }) => reports.audit(actor, ids.tripId, query), {
    paginated: true,
  });

  const missing = [...apiOperations.keys()].filter((id) => !registered.has(id));
  if (missing.length) throw new Error(`Missing backend operations: ${missing.join(', ')}`);
  return router;
}
