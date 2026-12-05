import { Test } from '@nestjs/testing';
import { UnauthorizedException, ConflictException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { scrypt, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { SecurityPolicyService } from '../security/security-policy.service';
import { SessionService } from '../security/session.service';
import { MfaService } from '../security/mfa.service';
import { AuditService } from '../audit/audit.service';

// Mock secrets access: unit tests must not depend on JWT_* env vars.
jest.mock('../../common/config/env-secrets', () => ({
  getSecret: jest.fn(() => 'test-secret-0123456789abcdef0123456789abcdef'),
}));

/** Build a real scrypt hash matching the format used by AuthService ($scrypt$N$salt$hash) */
function scryptHash(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = randomBytes(32);
    scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(`$scrypt$16384$${salt.toString('hex')}$${derivedKey.toString('hex')}`);
    });
  });
}

describe('AuthService', () => {
  let service: AuthService;
  let prisma: any;
  let jwt: any;

  const baseUser = {
    id: 'u1',
    email: 'a@b.com',
    name: 'A',
    passwordHash: null as string | null,
    refreshTokenHash: null as string | null,
    workspaceMembers: [],
    totpEnabled: false,
    totpSecret: null as string | null,
    totpRecoveryCodes: [] as string[],
    active: true,
    isSystemAdmin: false,
  };

  beforeEach(async () => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      passwordResetToken: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      workspaceMember: {
        findFirst: jest.fn(),
      },
      session: {
        create: jest.fn().mockResolvedValue({ id: 's1' }),
        update: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      passwordHistory: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({}),
      },
      setting: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      // generateTokens 用交互式事务；测试里直接把同一份 mock 当 tx 用
      $transaction: jest.fn(async (arg: any) =>
        typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
      ),
    };
    jwt = {
      sign: jest.fn().mockReturnValue('signed-token'),
      verify: jest.fn().mockReturnValue({ sub: 'u1', email: 'a@b.com' }),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        {
          provide: MailService,
          useValue: {
            isConfigured: jest.fn().mockReturnValue(false),
            sendPasswordResetEmail: jest.fn().mockResolvedValue(true),
          },
        },
        // 安全策略：单测只关心认证流程，策略细节由 security-policy.spec.ts 覆盖
        {
          provide: SecurityPolicyService,
          useValue: {
            getPolicy: jest.fn().mockResolvedValue({
              password: {
                minLength: 8,
                requireUppercase: false,
                requireLowercase: false,
                requireDigit: false,
                requireSymbol: false,
                maxAgeDays: 0,
                historyCount: 0,
                lockoutThreshold: 5,
                lockoutMinutes: 15,
              },
              session: { idleMinutes: 30, absoluteHours: 12 },
              mfa: { policy: 'optional' },
              audit: { retentionDays: 180 },
            }),
            assertPasswordStrength: jest.fn(),
            isPasswordExpired: jest.fn().mockReturnValue(false),
            requiresMfaEnrollment: jest.fn().mockReturnValue(false),
          },
        },
        {
          provide: SessionService,
          useValue: {
            create: jest.fn().mockResolvedValue('s1'),
            validate: jest.fn().mockResolvedValue(true),
            revoke: jest.fn().mockResolvedValue(undefined),
            revokeAllForUser: jest.fn().mockResolvedValue(0),
            listActive: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: MfaService,
          useValue: {
            status: jest.fn().mockResolvedValue({ enabled: false, enrolledAt: null, recoveryCodesLeft: 0 }),
            verifyLoginCode: jest.fn().mockResolvedValue(true),
          },
        },
        { provide: AuditService, useValue: { log: jest.fn().mockResolvedValue(undefined) } },
      ],
    }).compile();

    service = moduleRef.get(AuthService);
  });

  // ── login (SECURITY regression: no password reset on failure) ──

  it('login: wrong password throws Unauthorized and does NOT reset the password', async () => {
    const user = { ...baseUser, passwordHash: await scryptHash('correct-password') };
    prisma.user.findUnique.mockResolvedValue(user);

    await expect(
      service.login({ email: 'a@b.com', password: 'wrong-password' }),
    ).rejects.toThrow(UnauthorizedException);

    // The critical assertion: a failed login must never write a new hash
    // 失败登录不再等于"不写库"——要累加 failedLoginCount 做锁定，
    // 但绝不能写 passwordHash（历史漏洞：失败时重置口令 = 账号接管）
    expect(prisma.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ passwordHash: expect.anything() }) }),
    );
  });

  it('login: unknown email throws Unauthorized and never writes', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.login({ email: 'nobody@x.com', password: 'whatever' }),
    ).rejects.toThrow(UnauthorizedException);
    // 失败登录不再等于"不写库"——要累加 failedLoginCount 做锁定，
    // 但绝不能写 passwordHash（历史漏洞：失败时重置口令 = 账号接管）
    expect(prisma.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ passwordHash: expect.anything() }) }),
    );
  });

  it('login: malformed stored hash throws Unauthorized and never writes', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash: 'not-a-valid-hash' });

    await expect(
      service.login({ email: 'a@b.com', password: 'anything' }),
    ).rejects.toThrow(UnauthorizedException);
    // 失败登录不再等于"不写库"——要累加 failedLoginCount 做锁定，
    // 但绝不能写 passwordHash（历史漏洞：失败时重置口令 = 账号接管）
    expect(prisma.user.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ passwordHash: expect.anything() }) }),
    );
  });

  it('login: correct password returns tokens and sanitized user', async () => {
    const user = { ...baseUser, passwordHash: await scryptHash('correct-password') };
    prisma.user.findUnique.mockResolvedValue(user);

    const result: any = await service.login({ email: 'a@b.com', password: 'correct-password' });

    expect(result.accessToken).toBe('signed-token');
    expect(result.refreshToken).toEqual(expect.any(String));
    expect(result.user.id).toBe('u1');
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.user).not.toHaveProperty('refreshTokenHash');
    // generateTokens() writes the refreshTokenHash via updateMany (atomic rotation)…
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'u1' }),
        data: expect.objectContaining({ refreshTokenHash: expect.any(String) }),
      }),
    );
    // …but login must NEVER write passwordHash (P0 regression guard)
    const passwordWrites = prisma.user.updateMany.mock.calls.filter(
      (call: any[]) => call[0]?.data?.passwordHash !== undefined,
    );
    expect(passwordWrites).toHaveLength(0);
  });

  it('login: legacy bcrypt hash is transparently migrated only after successful verification', async () => {
    const bcryptHash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash: bcryptHash });

    await service.login({ email: 'a@b.com', password: 'correct-password' });

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u1' },
        data: expect.objectContaining({ passwordHash: expect.stringContaining('$scrypt$') }),
      }),
    );
  });

  // ── register ──

  it('register: duplicate email throws ConflictException', async () => {
    prisma.user.findUnique.mockResolvedValue({ ...baseUser, passwordHash: 'x' });

    await expect(
      service.register({ email: 'a@b.com', password: 'password123' }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('register: new user creates scrypt hash and returns tokens', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue({
      ...baseUser,
      passwordHash: await scryptHash('password123'),
    });

    const result = await service.register({ email: 'new@b.com', password: 'password123', name: 'New' });

    expect(prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          passwordHash: expect.stringContaining('$scrypt$'),
        }),
      }),
    );
    expect(result.accessToken).toBe('signed-token');
  });

  // ── refresh ──

  it('refresh: valid refresh token rotates and returns new tokens', async () => {
    const user = { ...baseUser, refreshTokenHash: 'PRESENTED-TOKEN-HASH' };
    prisma.user.findFirst.mockResolvedValue(user);
    prisma.user.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.refresh('signed-token');

    expect(result.accessToken).toBe('signed-token');
    expect(prisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'u1' }),
        data: expect.objectContaining({ refreshTokenHash: expect.any(String) }),
      }),
    );
  });

  it('refresh: token whose stored hash was rotated is rejected', async () => {
    // Stored hash does not match the presented token → findFirst returns null → Unauthorized
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(service.refresh('signed-token')).rejects.toThrow(UnauthorizedException);
  });

  // ── logout ──

  it('logout: clears the refresh token hash', async () => {
    await service.logout('u1');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { refreshTokenHash: null },
    });
  });
});
