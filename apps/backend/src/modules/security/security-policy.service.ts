import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * 安全策略（三级等保 8.1.4 身份鉴别 / 访问控制）
 *
 * 集中管理口令强度、有效期、复用限制、失败锁定、会话超时、MFA 强制档位。
 * 存储：settings 表 key = `security.policy`（JSON 明文——不含密钥，无需加密）。
 * 读取：每次现读（策略变更要立即生效，不做进程内缓存）；查询是主键命中，开销可忽略。
 */

export type MfaPolicy = 'optional' | 'admins' | 'all';

export interface SecurityPolicy {
  password: {
    minLength: number;
    requireUppercase: boolean;
    requireLowercase: boolean;
    requireDigit: boolean;
    requireSymbol: boolean;
    /** 口令有效期（天）。0 = 不过期。 */
    maxAgeDays: number;
    /** 禁止复用最近 N 次口令。0 = 不检查。 */
    historyCount: number;
    /** 连续失败 N 次锁定。0 = 不锁定。 */
    lockoutThreshold: number;
    /** 锁定时长（分钟） */
    lockoutMinutes: number;
  };
  session: {
    /** 空闲超时（分钟） */
    idleMinutes: number;
    /** 绝对超时（小时） */
    absoluteHours: number;
  };
  mfa: {
    /** optional=全员可选 / admins=平台管理员强制 / all=全员强制 */
    policy: MfaPolicy;
  };
  audit: {
    /** 审计日志保留天数（等保要求 ≥ 6 个月 = 180） */
    retentionDays: number;
  };
}

export const POLICY_SETTING_KEY = 'security.policy';

export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  password: {
    minLength: 12,
    requireUppercase: true,
    requireLowercase: true,
    requireDigit: true,
    requireSymbol: true,
    maxAgeDays: 90,
    historyCount: 5,
    lockoutThreshold: 5,
    lockoutMinutes: 15,
  },
  session: { idleMinutes: 30, absoluteHours: 12 },
  mfa: { policy: 'optional' },
  audit: { retentionDays: 180 },
};

/** 口令校验失败原因（前端按 code 出 i18n 文案，不放中文进后端） */
export type PasswordIssue =
  | 'TOO_SHORT'
  | 'NEED_UPPERCASE'
  | 'NEED_LOWERCASE'
  | 'NEED_DIGIT'
  | 'NEED_SYMBOL'
  | 'CONTAINS_IDENTITY'
  | 'REUSED_RECENT'
  | 'TOO_LONG';

const MAX_PASSWORD_LENGTH = 128;

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

/** 把任意输入收敛成合法策略（管理员乱填不会把系统锁死） */
export function normalizePolicy(raw: unknown): SecurityPolicy {
  const d = DEFAULT_SECURITY_POLICY;
  const r = (raw ?? {}) as Record<string, any>;
  const p = (r.password ?? {}) as Record<string, any>;
  const s = (r.session ?? {}) as Record<string, any>;
  const m = (r.mfa ?? {}) as Record<string, any>;
  const a = (r.audit ?? {}) as Record<string, any>;

  const mfaPolicy: MfaPolicy =
    m.policy === 'all' || m.policy === 'admins' || m.policy === 'optional'
      ? m.policy
      : d.mfa.policy;

  return {
    password: {
      minLength: clampInt(p.minLength, 8, 64, d.password.minLength),
      requireUppercase: bool(p.requireUppercase, d.password.requireUppercase),
      requireLowercase: bool(p.requireLowercase, d.password.requireLowercase),
      requireDigit: bool(p.requireDigit, d.password.requireDigit),
      requireSymbol: bool(p.requireSymbol, d.password.requireSymbol),
      maxAgeDays: clampInt(p.maxAgeDays, 0, 3650, d.password.maxAgeDays),
      historyCount: clampInt(p.historyCount, 0, 24, d.password.historyCount),
      lockoutThreshold: clampInt(p.lockoutThreshold, 0, 100, d.password.lockoutThreshold),
      lockoutMinutes: clampInt(p.lockoutMinutes, 1, 1440, d.password.lockoutMinutes),
    },
    session: {
      // 空闲最低 5 分钟，防止配成 0 导致"刚登录就掉线"
      idleMinutes: clampInt(s.idleMinutes, 5, 1440, d.session.idleMinutes),
      absoluteHours: clampInt(s.absoluteHours, 1, 720, d.session.absoluteHours),
    },
    mfa: { policy: mfaPolicy },
    audit: { retentionDays: clampInt(a.retentionDays, 30, 3650, d.audit.retentionDays) },
  };
}

@Injectable()
export class SecurityPolicyService {
  private readonly logger = new Logger(SecurityPolicyService.name);
  /**
   * 短 TTL 进程内缓存：策略在"每次鉴权"都要读（JwtStrategy + MfaEnforcementGuard），
   * 不缓存就是每请求多打一次 settings 表。5 秒的窗口对"改策略立即生效"没有体感影响，
   * 且 updatePolicy 会主动失效本进程缓存。
   */
  private cache: { policy: SecurityPolicy; at: number } | null = null;
  private static readonly CACHE_TTL_MS = 5_000;

  constructor(private prisma: PrismaService) {}

  async getPolicy(): Promise<SecurityPolicy> {
    if (this.cache && Date.now() - this.cache.at < SecurityPolicyService.CACHE_TTL_MS) {
      return this.cache.policy;
    }
    try {
      const row = await this.prisma.setting.findUnique({ where: { key: POLICY_SETTING_KEY } });
      const policy = row ? normalizePolicy(JSON.parse(row.value)) : DEFAULT_SECURITY_POLICY;
      this.cache = { policy, at: Date.now() };
      return policy;
    } catch (e) {
      // 配置损坏不能把登录打死：回退默认值并留痕
      this.logger.warn('security.policy 解析失败，回退默认策略: ' + (e as Error).message);
      return DEFAULT_SECURITY_POLICY;
    }
  }

  async updatePolicy(patch: unknown): Promise<SecurityPolicy> {
    const current = await this.getPolicy();
    const merged = normalizePolicy({
      password: { ...current.password, ...((patch as any)?.password ?? {}) },
      session: { ...current.session, ...((patch as any)?.session ?? {}) },
      mfa: { ...current.mfa, ...((patch as any)?.mfa ?? {}) },
      audit: { ...current.audit, ...((patch as any)?.audit ?? {}) },
    });
    await this.prisma.setting.upsert({
      where: { key: POLICY_SETTING_KEY },
      create: { key: POLICY_SETTING_KEY, value: JSON.stringify(merged), isSecret: false },
      update: { value: JSON.stringify(merged) },
    });
    // 主动失效本进程缓存：设置页点保存后，下一次请求就按新策略走
    this.cache = { policy: merged, at: Date.now() };
    return merged;
  }

  /**
   * 口令强度校验（不含历史复用——那要查库，由调用方传 previousHashes）。
   * 抛 BadRequestException 时 errors 里带 code 列表，前端逐条展示。
   */
  assertPasswordStrength(
    password: string,
    policy: SecurityPolicy,
    identity?: { email?: string | null; name?: string | null },
  ): void {
    const plain = String(password ?? '');
    const issues: PasswordIssue[] = [];
    const p = policy.password;

    if (plain.length > MAX_PASSWORD_LENGTH) issues.push('TOO_LONG');
    if (plain.length < p.minLength) issues.push('TOO_SHORT');
    if (p.requireUppercase && !/[A-Z]/.test(plain)) issues.push('NEED_UPPERCASE');
    if (p.requireLowercase && !/[a-z]/.test(plain)) issues.push('NEED_LOWERCASE');
    if (p.requireDigit && !/\d/.test(plain)) issues.push('NEED_DIGIT');
    if (p.requireSymbol && !/[^A-Za-z0-9]/.test(plain)) issues.push('NEED_SYMBOL');

    // 不许把账号/姓名塞进口令（等保测评的高频扣分点）
    const lower = plain.toLowerCase();
    const email = (identity?.email ?? '').toLowerCase().trim();
    if (email) {
      const localPart = email.split('@')[0];
      if (localPart.length >= 3 && lower.includes(localPart)) issues.push('CONTAINS_IDENTITY');
      if (lower.includes(email)) issues.push('CONTAINS_IDENTITY');
    }
    const name = (identity?.name ?? '').trim().toLowerCase();
    if (name.length >= 3 && lower.includes(name)) issues.push('CONTAINS_IDENTITY');

    if (issues.length) {
      throw new BadRequestException({
        message: 'Password does not meet the security policy',
        code: 'PASSWORD_POLICY_VIOLATION',
        issues: Array.from(new Set(issues)),
      });
    }
  }

  /** 口令是否过期（maxAgeDays=0 表示不过期） */
  isPasswordExpired(
    policy: SecurityPolicy,
    user: { passwordChangedAt?: Date | null; createdAt?: Date | null },
    now: Date = new Date(),
  ): boolean {
    const days = policy.password.maxAgeDays;
    if (!days || days <= 0) return false;
    const since = user.passwordChangedAt ?? user.createdAt ?? null;
    if (!since) return false;
    return now.getTime() - since.getTime() > days * 24 * 60 * 60 * 1000;
  }

  /** 是否必须绑定 MFA（按策略档位 + 是否平台管理员） */
  requiresMfaEnrollment(
    policy: SecurityPolicy,
    user: { isSystemAdmin?: boolean | null },
  ): boolean {
    if (policy.mfa.policy === 'all') return true;
    if (policy.mfa.policy === 'admins') return user.isSystemAdmin === true;
    return false;
  }
}
