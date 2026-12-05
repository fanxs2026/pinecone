import { Injectable, Logger, UnauthorizedException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes, createHash } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { getEffectiveRegistrationMode } from '../../common/config/registration-mode';
import { firstUserBecomesAdminEnabled } from '../../common/config/platform-admin';
import { MailService } from '../mail/mail.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { getSecret } from '../../common/config/env-secrets';
import { hashPassword, verifyPassword } from '../../common/utils/password';
import { SecurityPolicyService } from '../security/security-policy.service';
import { SessionService } from '../security/session.service';
import { MfaService } from '../security/mfa.service';
import { AuditService } from '../audit/audit.service';

// 密码重置令牌有效期：30 分钟
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

function getAccessSecret(): string {
  return getSecret('JWT_ACCESS_SECRET', 32);
}

// Opaque refresh token: 48 random bytes, base64url (no user info embedded).
// Stored as SHA-256 to avoid holding the raw token in the DB and to
// guarantee constant-time comparison semantics (bcrypt truncates at 72 bytes,
// which made JWT refresh rotation cryptographically broken — old tokens
// stayed valid forever).
const REFRESH_TOKEN_BYTES = 48;

function generateRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
}

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * 认证服务：注册/登录（含双因子第二步）/刷新/改密/重置。
 * 口令哈希与校验已抽到 common/utils/password（MfaService 也复用）。
 */
@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private mailService: MailService,
    private policyService: SecurityPolicyService,
    private sessionService: SessionService,
    private mfaService: MfaService,
    private audit: AuditService,
  ) {}

  /**
   * 有效注册模式（open|whitelist|invite）。
   * fail-closed（发布门禁 Fix#2）+ trim/白名单校验（F-001）——统一复用公共 helper，
   * 与 registration-admin 管理端保持一致（P1-2/F-005）。
   */
  private getEffectiveMode(): string {
    return getEffectiveRegistrationMode();
  }

  /** 当前注册模式（open|whitelist|invite）——注册页据此提示是否需要邀请码 */
  getRegistrationMode(): string {
    return this.getEffectiveMode();
  }

  async register(dto: RegisterDto) {
    // H4 修复：邮箱统一小写（防大小写变体重复账号）
    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({
      where: { email },
    });
    if (existing) {
      throw new ConflictException('Email already registered');
    }

    // 注册模式控制：open（默认，任何人可注册）/ whitelist（仅白名单邮箱）/ invite（需邀请码）
    const mode = this.getEffectiveMode();
    if (mode === 'whitelist') {
      const whitelisted = await this.prisma.registrationWhitelist.findUnique({
        where: { email },
      });
      if (!whitelisted) {
        throw new ForbiddenException('Registration is restricted. Contact your administrator.');
      }
    } else if (mode === 'invite') {
      const code = dto.inviteCode?.trim();
      if (!code) {
        throw new ForbiddenException('An invitation code is required to register');
      }
      // 条件原子消费（防 TOCTOU 并发超用）：
      // 原生参数化 SQL 条件更新——仅当 active 且未过期且 used_count < max_uses 时递增，
      // 数据库行级锁保证并发竞争时只有一个请求成功（影响行数=1），其余返回 0
      const consume = await this.prisma.$executeRaw`
        UPDATE invite_codes
        SET "usedCount" = "usedCount" + 1, "updatedAt" = now()
        WHERE code = ${code}
          AND "active" = true
          AND ("expiresAt" IS NULL OR "expiresAt" > now())
          AND "usedCount" < "maxUses"
      `;
      if (consume === 0) {
        throw new ForbiddenException('Invalid or expired invitation code');
      }
      try {
        const user = await this.createUser(dto, email);
        return user;
      } catch (e) {
        // 用户创建失败则回滚邀请码用量
        await this.prisma.inviteCode.updateMany({
          where: { code },
          data: { usedCount: { decrement: 1 } },
        }).catch(() => {});
        throw e;
      }
    }

    return this.createUser(dto, email);
  }

  private async createUser(dto: RegisterDto, email: string) {
    // 注册即受口令策略约束（等保 8.1.4.1）：强度不足直接 400，不建号
    const policy = await this.policyService.getPolicy();
    this.policyService.assertPasswordStrength(dto.password, policy, { email, name: dto.name });

    const passwordHash = await hashPassword(dto.password);
    let user: any;
    try {
      user = await this.prisma.user.create({
        data: {
          email,
          name: dto.name,
          passwordHash,
          passwordChangedAt: new Date(),
        },
      });
    } catch (e: any) {
      // P3-2 修复：并发注册同邮箱 → 唯一约束冲突（P2002）→ 409 而非 500
      if (e?.code === 'P2002') {
        throw new ConflictException('Email already registered');
      }
      throw e;
    }

    // 首个注册用户自动成为平台管理员（便携包默认开启，见 .env FIRST_USER_BECOMES_ADMIN）
    // 只有「库里恰好只有这一个用户」才授予：并发注册时会变成 2，宁漏授不误授。
    if (firstUserBecomesAdminEnabled()) {
      const total = await this.prisma.user.count();
      if (total === 1 && user.isSystemAdmin !== true) {
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { isSystemAdmin: true },
        });
        new Logger('PlatformAdmin').log(
          `first user ${user.email} granted platform admin (FIRST_USER_BECOMES_ADMIN=true)`,
        );
      }
    }

    // 注册即建立会话：所有 access token 必须带 sid，否则 JwtStrategy 会以
    // "Session required, please sign in again" 拒绝（E2E E7 曾因此 401）。
    // 不传 ip/userAgent：注册端点拿不到请求上下文，登录流程会补齐。
    const sessionId = await this.sessionService.create(user.id, {
      mfaVerified: false,
    });
    const tokens = await this.generateTokens(user.id, user.email, { sessionId });
    return { user: this.sanitizeUser(user), ...tokens };
  }

  /**
   * 忘记密码：生成一次性重置令牌。
   * - 无论邮箱是否存在都返回成功（防用户枚举）；仅当用户存在时生成令牌
   * - 令牌 30 分钟有效、一次性，重置后作废
   * - 已配置 SMTP：发送重置邮件，响应不返回 token（emailSent: true）
   * - 未配置 SMTP（演示模式）：响应直接返回 resetToken 供前端展示
   */
  async forgotPassword(dto: ForgotPasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
      select: { id: true },
    });
    if (!user) {
      // 防枚举：统一响应成功
      return { emailSent: false, mode: 'demo' };
    }

    // 作废该用户所有未使用的旧令牌
    await this.prisma.passwordResetToken.deleteMany({
      where: { userId: user.id, usedAt: null },
    });

    const token = randomBytes(32).toString('hex');
    const tokenHash = hashRefreshToken(token); // SHA-256，DB 不存明文
    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    // 配置了 SMTP → 发送邮件（不返回 token）
    if (this.mailService.isConfigured()) {
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:6173';
      const resetLink = `${frontendUrl}/reset-password?token=${token}`;
      const sent = await this.mailService.sendPasswordResetEmail(dto.email, resetLink);
      if (!sent) {
        // 安全修复（H-03）：SMTP 失败禁止回落 resetToken——
        // 否则攻击者在邮件故障窗口可对受害者触发 forgot-password 直接拿令牌 → 账户接管
        console.error(`[AuthService] reset email to ${dto.email} failed (SMTP); token NOT exposed`);
        return { emailSent: false, mode: 'smtp-error' };
      }
      return { emailSent: true, mode: 'smtp' };
    }

    // 演示模式（未配置 SMTP）：仅开发环境可返回 token 供前端展示；
    // F-04 修复：生产环境禁止返回 resetToken（防止生产误配未设 EMAIL_* 时账户接管）
    if (process.env.NODE_ENV === 'production') {
      console.error(`[AuthService] SMTP not configured in production; reset email to ${dto.email} skipped, token NOT exposed`);
      return { emailSent: false, mode: 'smtp-not-configured' };
    }
    return { emailSent: false, mode: 'demo', resetToken: token };
  }

  /**
   * 重置密码：校验令牌（存在/未使用/未过期）→ 更新密码 → 作废令牌 → 强制所有会话下线。
   */
  async resetPassword(dto: ResetPasswordDto) {
    const tokenHash = hashRefreshToken(dto.token);
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('重置链接无效或已过期');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: record.userId },
      select: { email: true, name: true, passwordHash: true },
    });
    if (!target) throw new BadRequestException('重置链接无效或已过期');

    // 重置同样受口令策略约束（否则"忘记密码"成了绕过复杂度要求的后门）
    const policy = await this.policyService.getPolicy();
    this.policyService.assertPasswordStrength(dto.newPassword, policy, {
      email: target.email,
      name: target.name,
    });

    const passwordHash = await hashPassword(dto.newPassword);
    await this.prisma.$transaction([
      // 1. 更新密码 + 记录变更时间（口令有效期重新计时）
      this.prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash,
          passwordChangedAt: new Date(),
          refreshTokenHash: null,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      }),
      // 2. 旧口令进历史（防复用校验用）
      this.prisma.passwordHistory.create({
        data: { userId: record.userId, passwordHash: target.passwordHash },
      }),
      // 3. 令牌一次性作废
      this.prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
    ]);

    // 4. 所有会话强制下线（含 access token，靠 session 表校验实现即时失效）
    const revoked = await this.sessionService.revokeAllForUser(record.userId);
    await this.audit.log({
      action: 'PASSWORD_RESET',
      category: 'AUTH',
      actorId: record.userId,
      actorEmail: target.email,
      detail: { revokedSessions: revoked },
    });

    return { success: true };
  }

  /**
   * 登录第一步。
   *
   * 等保 8.1.4.1 / 8.1.4.2 的落点：
   * - 连续失败达阈值 → 锁定一段时间（DB 持久化，多实例一致）
   * - 账号已绑定 TOTP → **不发 token**，只发一次性 mfaToken（5 分钟、scope=mfa），
   *   必须第二步验码通过才真正建立会话
   * - 策略要求但尚未绑定 → 正常登录，但响应带 mustEnrollMfa，前端强制跳绑定页
   * - 口令过期 → 响应带 passwordExpired，前端强制跳改密
   */
  async login(dto: LoginDto, meta: { ip?: string | null; userAgent?: string | null } = {}) {
    const policy = await this.policyService.getPolicy();
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      await this.audit.log({
        action: 'LOGIN_FAILED',
        category: 'AUTH',
        result: 'FAILURE',
        actorEmail: email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { reason: 'UNKNOWN_ACCOUNT' },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // 锁定期内直接拒绝（不泄露"密码对不对"）
    const now = new Date();
    if (user.lockedUntil && user.lockedUntil.getTime() > now.getTime()) {
      await this.audit.log({
        action: 'LOGIN_BLOCKED_LOCKED',
        category: 'AUTH',
        result: 'FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { lockedUntil: user.lockedUntil.toISOString() },
      });
      throw new UnauthorizedException({
        message: 'Account temporarily locked due to repeated failed logins',
        code: 'ACCOUNT_LOCKED',
        lockedUntil: user.lockedUntil.toISOString(),
      });
    }

    // SECURITY: verification failure must NEVER reset the password.
    // (The previous "temporary recovery patch" allowed account takeover:
    // anyone knowing an email could set the victim's password to any value.)
    let valid = false;
    let needsMigration = false;
    try {
      const result = await verifyPassword(dto.password, user.passwordHash);
      valid = result.valid;
      needsMigration = result.needsMigration;
    } catch {
      // Malformed stored hash — treat as invalid credentials, never reset.
      valid = false;
    }

    if (!valid) {
      const threshold = policy.password.lockoutThreshold;
      const failed = (user.failedLoginCount ?? 0) + 1;
      const lock = threshold > 0 && failed >= threshold;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: failed,
          lockedUntil: lock
            ? new Date(now.getTime() + policy.password.lockoutMinutes * 60_000)
            : null,
        },
      });
      await this.audit.log({
        action: lock ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        category: 'AUTH',
        result: 'FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { reason: 'BAD_PASSWORD', failedLoginCount: failed, threshold },
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    // 账号禁用校验：管理员可停用用户，禁用后禁止登录
    if (user.active === false) {
      await this.audit.log({
        action: 'LOGIN_FAILED',
        category: 'AUTH',
        result: 'FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { reason: 'ACCOUNT_DISABLED' },
      });
      throw new UnauthorizedException('Account is disabled. Contact your administrator.');
    }

    // 成功：清零失败计数
    if (user.failedLoginCount > 0 || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
    }

    // Only after a SUCCESSFUL verification, transparently upgrade a legacy
    // bcrypt hash to scrypt (safe: the caller proved knowledge of the password).
    if (needsMigration) {
      const newHash = await hashPassword(dto.password);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: newHash, passwordChangedAt: new Date() },
      });
    }

    // 已绑定双因子 → 第二步验证，绝不在此处签发可用 token
    if (user.totpEnabled) {
      const mfaToken = this.jwtService.sign(
        { sub: user.id, email: user.email, scope: 'mfa' },
        { expiresIn: '5m' },
      );
      await this.audit.log({
        action: 'LOGIN_MFA_CHALLENGE',
        category: 'AUTH',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return { mfaRequired: true as const, mfaToken };
    }

    const sessionId = await this.sessionService.create(user.id, {
      ip: meta.ip,
      userAgent: meta.userAgent,
      mfaVerified: false,
    });
    const tokens = await this.generateTokens(user.id, user.email, { sessionId });

    const mustEnrollMfa = this.policyService.requiresMfaEnrollment(policy, user);
    const passwordExpired = this.policyService.isPasswordExpired(policy, user);

    await this.audit.log({
      action: 'LOGIN_SUCCESS',
      category: 'AUTH',
      actorId: user.id,
      actorEmail: user.email,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { sessionId, mfaEnabled: false },
    });

    return {
      user: this.sanitizeUser(user),
      ...tokens,
      mustEnrollMfa,
      passwordExpired,
    };
  }

  /**
   * 登录第二步：用 mfaToken + 动态码（或恢复码）换取正式会话。
   */
  async verifyMfaLogin(
    mfaToken: string,
    code: string,
    meta: { ip?: string | null; userAgent?: string | null } = {},
  ) {
    let payload: { sub?: string; email?: string; scope?: string };
    try {
      payload = this.jwtService.verify(mfaToken);
    } catch {
      throw new UnauthorizedException({ message: 'MFA challenge expired', code: 'MFA_TOKEN_INVALID' });
    }
    if (payload.scope !== 'mfa' || !payload.sub) {
      throw new UnauthorizedException({ message: 'Invalid MFA challenge', code: 'MFA_TOKEN_INVALID' });
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.active === false) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const policy = await this.policyService.getPolicy();
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new UnauthorizedException({ message: 'Account temporarily locked', code: 'ACCOUNT_LOCKED' });
    }

    const ok = await this.mfaService.verifyLoginCode(user.id, code);
    if (!ok) {
      const threshold = policy.password.lockoutThreshold;
      const failed = (user.failedLoginCount ?? 0) + 1;
      const lock = threshold > 0 && failed >= threshold;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginCount: failed,
          lockedUntil: lock ? new Date(Date.now() + policy.password.lockoutMinutes * 60_000) : null,
        },
      });
      await this.audit.log({
        action: 'MFA_VERIFY_FAILED',
        category: 'AUTH',
        result: 'FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { failedLoginCount: failed },
      });
      throw new UnauthorizedException({ message: 'Invalid verification code', code: 'INVALID_TOTP' });
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null },
    });

    const sessionId = await this.sessionService.create(user.id, {
      ip: meta.ip,
      userAgent: meta.userAgent,
      mfaVerified: true,
    });
    const tokens = await this.generateTokens(user.id, user.email, { sessionId });
    const passwordExpired = this.policyService.isPasswordExpired(policy, user);

    await this.audit.log({
      action: 'LOGIN_SUCCESS',
      category: 'AUTH',
      actorId: user.id,
      actorEmail: user.email,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { sessionId, mfa: true },
    });

    return { user: this.sanitizeUser(user), ...tokens, mustEnrollMfa: false, passwordExpired };
  }

  /**
   * 修改口令（已登录用户）。
   * 校验：当前口令正确 + 新口令符合策略 + 不复用最近 N 次 + 新旧不同。
   * 成功后：写历史、更新 passwordChangedAt、踢掉除当前外所有会话、清 refresh token。
   */
  async changePassword(
    userId: string,
    dto: { currentPassword: string; newPassword: string },
    meta: { ip?: string | null; userAgent?: string | null; keepSessionId?: string } = {},
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    const ok = await verifyPassword(dto.currentPassword, user.passwordHash).catch(() => ({
      valid: false,
      needsMigration: false,
    }));
    if (!ok.valid) {
      await this.audit.log({
        action: 'PASSWORD_CHANGE_FAILED',
        category: 'AUTH',
        result: 'FAILURE',
        actorId: user.id,
        actorEmail: user.email,
        ip: meta.ip,
        detail: { reason: 'BAD_CURRENT_PASSWORD' },
      });
      throw new BadRequestException({ message: 'Current password is incorrect', code: 'INVALID_PASSWORD' });
    }

    const policy = await this.policyService.getPolicy();
    this.policyService.assertPasswordStrength(dto.newPassword, policy, {
      email: user.email,
      name: user.name,
    });

    // 新旧不能相同 + 不得复用最近 N 次
    const history = await this.prisma.passwordHistory.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: Math.max(policy.password.historyCount, 1),
      select: { passwordHash: true },
    });
    const candidates = [user.passwordHash, ...history.map((h) => h.passwordHash)];
    const reuseLimit = policy.password.historyCount > 0 ? policy.password.historyCount + 1 : 1;
    for (const prev of candidates.slice(0, reuseLimit)) {
      const same = await verifyPassword(dto.newPassword, prev).catch(() => ({ valid: false }));
      if (same.valid) {
        throw new BadRequestException({
          message: 'Password was used recently',
          code: 'PASSWORD_POLICY_VIOLATION',
          issues: ['REUSED_RECENT'],
        });
      }
    }

    const newHash = await hashPassword(dto.newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: newHash,
          passwordChangedAt: new Date(),
          refreshTokenHash: null,
          failedLoginCount: 0,
          lockedUntil: null,
        },
      }),
      this.prisma.passwordHistory.create({ data: { userId, passwordHash: user.passwordHash } }),
    ]);

    // 踢掉其它会话（当前会话保留，避免改完密码立刻被登出）
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null, ...(meta.keepSessionId ? { id: { not: meta.keepSessionId } } : {}) },
      select: { id: true },
    });
    for (const s of sessions) await this.sessionService.revoke(s.id, 'PASSWORD_CHANGED');

    await this.audit.log({
      action: 'PASSWORD_CHANGED',
      category: 'AUTH',
      actorId: user.id,
      actorEmail: user.email,
      ip: meta.ip,
      userAgent: meta.userAgent,
      detail: { revokedSessions: sessions.length },
    });

    return { success: true, revokedSessions: sessions.length };
  }

  async refresh(refreshToken: string) {
    const tokenHash = hashRefreshToken(refreshToken);
    const policy = await this.policyService.getPolicy();

    // 新模型：refresh token 绑定在会话上，按 hash 精确定位会话（多设备互不干扰）
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: true },
    });
    if (session) {
      if (session.revokedAt) {
        throw new UnauthorizedException('Session has been revoked');
      }
      const alive = await this.sessionService.validate(session.id, policy);
      if (!alive) {
        throw new UnauthorizedException('Session expired');
      }
      if (session.user.active === false) {
        throw new UnauthorizedException('Account is disabled. Contact your administrator.');
      }
      const tokens = await this.generateTokens(session.user.id, session.user.email, {
        expectedTokenHash: tokenHash,
        sessionId: session.id,
      });
      return { user: this.sanitizeUser(session.user), ...tokens };
    }

    // 兼容升级前签发的 refresh token（只挂在 user 上、没有会话）
    const user = await this.prisma.user.findFirst({ where: { refreshTokenHash: tokenHash } });
    if (!user) {
      // Token unknown: either forged or a replayed old token whose hash was
      // already rotated away. Rotation is enforced atomically below, so a
      // replayed token can never succeed twice.
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (user.active === false) {
      throw new UnauthorizedException('Account is disabled. Contact your administrator.');
    }

    const sessionId = await this.sessionService.create(user.id, {});
    const tokens = await this.generateTokens(user.id, user.email, {
      expectedTokenHash: tokenHash,
      sessionId,
    });
    return { user: this.sanitizeUser(user), ...tokens };
  }

  async logout(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash: null },
    });
    await this.sessionService.revokeAllForUser(userId);
  }

  /** F-01：凭 refresh token（cookie）撤销会话——access token 已过期时也能注销 */
  async logoutByRefreshToken(refreshToken: string) {
    const tokenHash = hashRefreshToken(refreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      select: { id: true },
    });
    if (session) await this.sessionService.revoke(session.id, 'LOGOUT');
    await this.prisma.user.updateMany({
      where: { refreshTokenHash: tokenHash },
      data: { refreshTokenHash: null },
    });
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        workspaceMembers: {
          include: { workspace: true },
        },
      },
    });
    if (!user) throw new UnauthorizedException('User not found');
    return this.sanitizeUser(user);
  }

  /**
   * 签发 access + refresh。
   *
   * - access token 带 `sid`（会话 ID）：后续请求由 JwtStrategy 校验会话是否仍有效，
   *   实现空闲/绝对超时与"改密即踢下线"（JWT 本身无法撤回）
   * - refresh token 不透明、DB 只存 sha256，轮换是原子 CAS：
   *   带上 expectedTokenHash 时，只有库里仍是这个旧 hash 才更新成功 → 并发重放只能赢一次
   * - refresh hash 同时写到 user（兼容旧逻辑）与 session（按 token 精确定位会话）
   */
  private async generateTokens(
    userId: string,
    email: string,
    opts: { expectedTokenHash?: string; sessionId?: string } = {},
  ) {
    const refreshToken = generateRefreshToken();
    const refreshTokenHash = hashRefreshToken(refreshToken);

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.updateMany({
        where: {
          id: userId,
          ...(opts.expectedTokenHash ? { refreshTokenHash: opts.expectedTokenHash } : {}),
        },
        data: { refreshTokenHash },
      });
      if (updated.count === 0) {
        throw new UnauthorizedException('Refresh token has already been used');
      }
      if (opts.sessionId) {
        await tx.session.update({
          where: { id: opts.sessionId },
          data: { refreshTokenHash },
        });
      }
    });

    const payload = opts.sessionId
      ? { sub: userId, email, sid: opts.sessionId }
      : { sub: userId, email };
    const accessToken = this.jwtService.sign(payload);

    return { accessToken, refreshToken };
  }

  private sanitizeUser(user: any) {
    // 双因子密钥/恢复码绝不能随用户对象返回（响应里出现一次就等于泄漏）
    const {
      passwordHash,
      refreshTokenHash,
      totpSecret,
      totpRecoveryCodes,
      ...safe
    } = user;
    return safe;
  }

  /**
   * SSO/OIDC 登录复用：为已存在（或刚创建）的用户签发 access + refresh token。
   * 不要求密码，供 SsoService 回调完成后直接发 cookie。
   */
  async issueTokens(userId: string, email: string) {
    const sessionId = await this.sessionService.create(userId, { mfaVerified: false });
    return this.generateTokens(userId, email, { sessionId });
  }
}
