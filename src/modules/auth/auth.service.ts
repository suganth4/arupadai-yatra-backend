import { randomInt, randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { RateLimitScope, Session } from '../../generated/prisma/client.ts';
import type { Env } from '../../config/env.ts';
import { AppError, conflict, unauthorized } from '../../utils/appError.ts';
import { lockKey, transaction, type Db, type PrismaClient } from '../../utils/db.ts';
import { digest, opaqueToken, sameDigest } from '../../utils/security.ts';
import { uuid } from '../../utils/validation.ts';
import { lockChallenge, takeQuota, userSelect } from './auth.repository.ts';
import type { SmsProvider } from './sms.ts';

const OTP_SECONDS = 300;
const RESEND_SECONDS = 60;
const FAMILY_DURATION = 30 * 24 * 60 * 60 * 1000;
const ACCESS_SECONDS = 15 * 60;
const GRANT_DURATION = 10 * 60 * 1000;

export type Actor = {
  id: string;
  sessionId: string;
  familyId: string;
  displayName: string;
  mobileNumber: string;
  locale: string;
  phoneVerifiedAt: Date;
};

type UserDto = Pick<Actor, keyof typeof userSelect>;
type Limit = { key: string; max: number; seconds?: number };

export function userDto(actor: UserDto): UserDto {
  const { id, displayName, mobileNumber, locale, phoneVerifiedAt } = actor;
  return { id, displayName, mobileNumber, locale, phoneVerifiedAt };
}

export class AuthService {
  private readonly jwtKey: Uint8Array;

  constructor(
    private readonly db: PrismaClient,
    private readonly env: Env,
    private readonly sms: SmsProvider,
  ) {
    this.jwtKey = Buffer.from(env.JWT_SECRET, 'utf8');
  }

  tokenHash(purpose: string, token: string) {
    return digest(this.env.TOKEN_HMAC_SECRET, purpose, token);
  }

  private otpHash(id: string, mobileNumber: string, otp: string) {
    return digest(this.env.OTP_HMAC_SECRET, 'otp', id, mobileNumber, otp);
  }

  private async quota(tx: Db, scope: RateLimitScope, limits: Limit[], now: Date) {
    for (const { key, max, seconds = 3600 } of limits) {
      const retry = await takeQuota(tx, scope, this.tokenHash('rate-limit', key), now, seconds, max);
      if (retry) throw new AppError(429, 'RATE_LIMITED', 'Too many requests', undefined, retry);
    }
  }

  throttle(scope: RateLimitScope, ...limits: Limit[]) {
    return transaction(this.db, (tx) => this.quota(tx, scope, limits, new Date()));
  }

  async requestOtp(mobileNumber: string, ip: string, device?: string) {
    const otp = this.env.DEV_LOGIN_OTP ?? randomInt(0, 1_000_000).toString().padStart(6, '0');
    const id = randomUUID();
    const challenge = await transaction(this.db, async (tx) => {
      await lockKey(tx, 'otp-phone', this.tokenHash('phone', mobileNumber));
      const now = new Date();
      const history = await tx.otpChallenge.findMany({
        where: { mobileNumber, createdAt: { gt: new Date(now.getTime() - 3600_000) } },
        orderBy: { createdAt: 'desc' },
        take: 5,
      });
      const latest = history[0];
      const wait = latest
        ? RESEND_SECONDS - Math.floor((now.getTime() - latest.createdAt.getTime()) / 1000)
        : 0;
      if (wait > 0 || history.length >= 5) {
        const retry =
          wait > 0
            ? wait
            : Math.max(1, Math.ceil((history[4].createdAt.getTime() + 3600_000 - now.getTime()) / 1000));
        throw new AppError(429, 'RATE_LIMITED', 'Try again later', undefined, retry);
      }
      await this.quota(
        tx,
        'OTP_REQUEST',
        [
          { key: `ip:${ip}`, max: 30 },
          ...(device ? [{ key: `device:${device}`, max: 10 }] : []),
          { key: 'global', max: this.env.SMS_GLOBAL_HOURLY_LIMIT },
        ],
        now,
      );
      await tx.otpChallenge.updateMany({
        where: { mobileNumber, status: { in: ['SENT', 'PENDING'] } },
        data: { status: 'REVOKED' },
      });
      return tx.otpChallenge.create({
        data: {
          id,
          mobileNumber,
          otpHash: this.otpHash(id, mobileNumber, otp),
          createdAt: now,
          expiresAt: new Date(now.getTime() + OTP_SECONDS * 1000),
        },
      });
    });

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sent = false;
    let messageId: string | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('SMS timed out'));
        }, 5000);
      });
      messageId = await Promise.race([
        timeout,
        this.sms.send({ mobileNumber, otp, challengeId: id, signal: controller.signal }),
      ]);
      sent = true;
    } catch {
      // An ambiguous provider failure consumes the send quota and cooldown.
    } finally {
      clearTimeout(timer);
    }
    const updated = await this.db.otpChallenge.updateMany({
      where: { id: challenge.id, status: 'PENDING' },
      data: { status: sent ? 'SENT' : 'FAILED', providerMessageId: sent ? messageId : undefined },
    });
    if (!sent || updated.count !== 1)
      throw new AppError(503, 'SMS_UNAVAILABLE', 'Unable to send a verification code');
    return { challengeId: id, expiresIn: OTP_SECONDS, resendAfter: RESEND_SECONDS };
  }

  async verifyOtp(challengeId: string, otp: string, ip: string) {
    await this.throttle('OTP_VERIFY', { key: `ip:${ip}`, max: 90, seconds: 900 });
    const result = await transaction(this.db, async (tx) => {
      const challenge = await lockChallenge(tx, challengeId);
      const now = new Date();
      if (
        !challenge ||
        challenge.status !== 'SENT' ||
        challenge.expiresAt <= now ||
        challenge.attemptCount >= 5
      )
        return null;
      const valid = sameDigest(challenge.otpHash, this.otpHash(challengeId, challenge.mobileNumber, otp));
      if (!valid) {
        await tx.otpChallenge.update({
          where: { id: challengeId },
          data: { attemptCount: { increment: 1 } },
        });
        return null;
      }
      await tx.otpChallenge.update({
        where: { id: challengeId },
        data: { status: 'CONSUMED', consumedAt: now },
      });
      const user = await tx.user.findUnique({
        where: { mobileNumber: challenge.mobileNumber },
        select: { ...userSelect, status: true },
      });
      if (user?.status === 'DISABLED') return null;
      if (user) return { profileRequired: false as const, session: await this.createSession(tx, user, now) };

      const registrationToken = opaqueToken();
      await tx.accountToken.create({
        data: {
          purpose: 'REGISTER',
          mobileNumber: challenge.mobileNumber,
          tokenHash: this.tokenHash('register', registrationToken),
          createdAt: now,
          expiresAt: new Date(now.getTime() + GRANT_DURATION),
        },
      });
      return { profileRequired: true as const, registrationToken };
    });
    if (!result) unauthorized();
    return result;
  }

  async register(
    input: { registrationToken: string; displayName: string; locale?: 'en' | 'ta' },
    ip: string,
  ) {
    await this.throttle('REGISTER', { key: `ip:${ip}`, max: 30 });
    const tokenHash = this.tokenHash('register', input.registrationToken);
    const result = await transaction(this.db, async (tx) => {
      const token = await tx.accountToken.findUnique({ where: { tokenHash } });
      if (!token?.mobileNumber || token.purpose !== 'REGISTER') return null;
      await lockKey(tx, 'register-phone', this.tokenHash('phone', token.mobileNumber));
      const now = new Date();
      const consumed = await tx.accountToken.updateMany({
        where: { id: token.id, consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (consumed.count !== 1) return null;
      if (await tx.user.findUnique({ where: { mobileNumber: token.mobileNumber }, select: { id: true } }))
        return 'conflict';
      const user = await tx.user.create({
        data: {
          mobileNumber: token.mobileNumber,
          displayName: input.displayName,
          locale: input.locale,
          phoneVerifiedAt: token.createdAt,
        },
        select: userSelect,
      });
      await tx.accountToken.updateMany({
        where: { purpose: 'REGISTER', mobileNumber: token.mobileNumber, consumedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      return this.createSession(tx, user, now);
    });
    if (!result) unauthorized();
    if (result === 'conflict') conflict('Verify the phone number again to sign in');
    return result;
  }

  private async createSession(tx: Db, user: UserDto, now: Date, previous?: Session) {
    const refreshToken = opaqueToken();
    const session = await tx.session.create({
      data: {
        userId: user.id,
        familyId: previous?.familyId ?? randomUUID(),
        refreshTokenHash: this.tokenHash('refresh', refreshToken),
        createdAt: now,
        expiresAt: previous?.expiresAt ?? new Date(now.getTime() + FAMILY_DURATION),
      },
    });
    if (previous)
      await tx.session.update({
        where: { id: previous.id },
        data: { revokedAt: now, replacedById: session.id },
      });
    const accessToken = await new SignJWT({ sid: session.id })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setIssuer(this.env.JWT_ISSUER)
      .setAudience(this.env.JWT_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(
        Math.min(
          Math.floor(now.getTime() / 1000) + ACCESS_SECONDS,
          Math.floor(session.expiresAt.getTime() / 1000),
        ),
      )
      .sign(this.jwtKey);
    return { accessToken, refreshToken, user: userDto(user) };
  }

  async refresh(refreshToken: string, ip: string) {
    await this.throttle('REFRESH', { key: `ip:${ip}`, max: 120, seconds: 900 });
    const refreshTokenHash = this.tokenHash('refresh', refreshToken);
    const result = await transaction(this.db, async (tx) => {
      const candidate = await tx.session.findUnique({
        where: { refreshTokenHash },
        select: { familyId: true },
      });
      if (!candidate) return null;
      await lockKey(tx, 'session-family', candidate.familyId);
      const session = await tx.session.findUnique({
        where: { refreshTokenHash },
        include: { user: { select: { ...userSelect, status: true } } },
      });
      const now = new Date();
      if (!session || session.expiresAt <= now) return null;
      if (session.replacedById) {
        await this.revoke(tx, session.familyId, now);
        return null;
      }
      if (session.revokedAt || session.user.status !== 'ACTIVE') return null;
      return this.createSession(tx, session.user, now, session);
    });
    if (!result) unauthorized();
    return result;
  }

  private revoke(tx: Db, familyId: string, now: Date) {
    return tx.session.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: now } });
  }

  async authenticate(header: string | undefined): Promise<Actor> {
    const token = header?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token || token.length > 4096) unauthorized();
    let ids: { id: string; sessionId: string };
    try {
      const { payload } = await jwtVerify(token, this.jwtKey, {
        algorithms: ['HS256'],
        issuer: this.env.JWT_ISSUER,
        audience: this.env.JWT_AUDIENCE,
        typ: 'JWT',
        requiredClaims: ['exp', 'sub', 'sid', 'iat'],
        maxTokenAge: ACCESS_SECONDS,
      });
      ids = { id: uuid.parse(payload.sub), sessionId: uuid.parse(payload.sid) };
    } catch {
      unauthorized();
    }
    return this.confirmActor(this.db, ids);
  }

  async confirmActor(tx: Db, ids: { id: string; sessionId: string }): Promise<Actor> {
    const session = await tx.session.findFirst({
      where: {
        id: ids.sessionId,
        userId: ids.id,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        user: { status: 'ACTIVE' },
      },
      select: { id: true, familyId: true, user: { select: userSelect } },
    });
    if (!session) unauthorized();
    return { ...session.user, sessionId: session.id, familyId: session.familyId };
  }

  async logout(actor: Actor) {
    await transaction(this.db, async (tx) => {
      await lockKey(tx, 'session-family', actor.familyId);
      await this.revoke(tx, actor.familyId, new Date());
    });
    return { ok: true };
  }

  updateProfile(actor: Actor, input: { displayName?: string; locale?: 'en' | 'ta' }) {
    return this.db.user.update({
      where: { id: actor.id, status: 'ACTIVE' },
      data: input,
      select: userSelect,
    });
  }
}
