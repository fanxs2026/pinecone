import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomInt } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptSecret, encryptSecret } from '../../common/utils/secret-cipher';
import { verifyPassword } from '../../common/utils/password';
import { buildOtpauthUrl, generateTotpSecret, verifyTotp } from '../../common/security/totp';

/**
 * TOTP 双因子（等保 8.1.4.2：两种或两种以上组合的鉴别技术）
 *
 * 生命周期：
 *   beginEnrollment  → 生成密钥并暂存（totpEnabled=false，此时不影响登录）
 *   confirmEnrollment→ 用户输入一次动态码，校验通过才真正启用，并一次性发放恢复码
 *   verifyLogin      → 登录第二步校验（动态码 or 恢复码）
 *   disable          → 需要「密码 + 当前动态码」双确认，防止会话被劫持后直接关掉 2FA
 *
 * 密钥永不明文落库：AES-256-GCM（secret-cipher）加密后才写 totpSecret。
 * 恢复码只存 sha256，明文仅在启用成功时返回一次。
 */

const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混的 I/O/0/1

function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(code.replace(/[\s-]/g, '').toUpperCase(), 'utf8').digest('hex');
}

function generateRecoveryCode(): string {
  let s = '';
  for (let i = 0; i < 10; i++) {
    if (i === 5) s += '-';
    s += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
  }
  return s; // 形如 ABCDE-FGHJK
}

export interface MfaStatus {
  enabled: boolean;
  enrolledAt: Date | null;
  recoveryCodesLeft: number;
}

@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(private prisma: PrismaService) {}

  async status(userId: string): Promise<MfaStatus> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpEnabled: true, totpEnrolledAt: true, totpRecoveryCodes: true },
    });
    if (!u) throw new NotFoundException('User not found');
    return {
      enabled: u.totpEnabled,
      enrolledAt: u.totpEnrolledAt,
      recoveryCodesLeft: u.totpRecoveryCodes.length,
    };
  }

  /**
   * 第一步：生成密钥。此阶段 totpEnabled 仍为 false，
   * 用户没扫码完成也不会把自己锁在门外。
   */
  async beginEnrollment(
    userId: string,
    email: string,
  ): Promise<{ secret: string; otpauthUrl: string }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpEnabled: true },
    });
    if (!u) throw new NotFoundException('User not found');
    if (u.totpEnabled) throw new BadRequestException('MFA is already enabled');

    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: encryptSecret(secret), totpEnabled: false },
    });
    return { secret, otpauthUrl: buildOtpauthUrl(secret, email) };
  }

  /**
   * 第二步：用户输入动态码确认绑定，成功后一次性返回 10 个恢复码（明文，仅此一次）。
   */
  async confirmEnrollment(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpSecret: true, totpEnabled: true },
    });
    if (!u) throw new NotFoundException('User not found');
    if (u.totpEnabled) throw new BadRequestException('MFA is already enabled');
    if (!u.totpSecret) throw new BadRequestException('Enrollment not started');

    const secret = decryptSecret(u.totpSecret);
    if (!verifyTotp(secret, code)) {
      throw new BadRequestException({ message: 'Invalid verification code', code: 'INVALID_TOTP' });
    }

    const plain = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totpEnabled: true,
        totpEnrolledAt: new Date(),
        totpRecoveryCodes: plain.map(hashRecoveryCode),
      },
    });
    this.logger.log(`MFA enabled for user ${userId}`);
    return { recoveryCodes: plain };
  }

  /** 关闭双因子：必须同时给出密码与当前动态码 */
  async disable(userId: string, password: string, code: string): Promise<{ ok: true }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true, totpSecret: true, totpEnabled: true },
    });
    if (!u) throw new NotFoundException('User not found');
    if (!u.totpEnabled) throw new BadRequestException('MFA is not enabled');

    // 口令是 scrypt 存的（不是 bcrypt！），必须走统一的 verifyPassword，
    // 否则 bcrypt.compare 对 scrypt 串恒为 false → 永远无法关闭双因子。
    const pwd = await verifyPassword(password ?? '', u.passwordHash).catch(() => ({ valid: false }));
    if (!pwd.valid) {
      throw new BadRequestException({ message: 'Invalid password', code: 'INVALID_PASSWORD' });
    }
    const secret = u.totpSecret ? decryptSecret(u.totpSecret) : '';
    if (!secret || !verifyTotp(secret, code)) {
      throw new BadRequestException({ message: 'Invalid verification code', code: 'INVALID_TOTP' });
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { totpEnabled: false, totpSecret: null, totpRecoveryCodes: [], totpEnrolledAt: null },
    });
    return { ok: true };
  }

  /**
   * 登录第二步校验：先试动态码，再试恢复码（命中即从列表移除，一次性）。
   * 返回 true 表示通过。
   */
  async verifyLoginCode(userId: string, code: string): Promise<boolean> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpSecret: true, totpEnabled: true, totpRecoveryCodes: true },
    });
    if (!u || !u.totpEnabled || !u.totpSecret) return false;

    // 恢复码优先：即使 TOTP 密钥因实例密钥轮换/数据损坏无法解密，
    // 用户仍可用恢复码登录并完成重新绑定，不会被永久锁死。
    const hashed = hashRecoveryCode(code ?? '');
    if (u.totpRecoveryCodes.includes(hashed)) {
      await this.prisma.user.update({
        where: { id: userId },
        data: { totpRecoveryCodes: u.totpRecoveryCodes.filter((h) => h !== hashed) },
      });
      this.logger.warn(`recovery code consumed for user ${userId}, left=${u.totpRecoveryCodes.length - 1}`);
      return true;
    }

    let secret: string;
    try {
      secret = decryptSecret(u.totpSecret);
    } catch {
      // 降级为「验证码错误」(401)，不再抛 500。恢复码分支已在上方处理。
      this.logger.warn(`TOTP secret undecryptable for user ${userId} (key rotated or data corrupt)`);
      return false;
    }
    return verifyTotp(secret, code);
  }

  /** 重新生成恢复码（要求已启用 + 当前动态码有效） */
  async regenerateRecoveryCodes(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const u = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpSecret: true, totpEnabled: true },
    });
    if (!u || !u.totpEnabled || !u.totpSecret) throw new BadRequestException('MFA is not enabled');
    if (!verifyTotp(decryptSecret(u.totpSecret), code)) {
      throw new BadRequestException({ message: 'Invalid verification code', code: 'INVALID_TOTP' });
    }
    const plain = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpRecoveryCodes: plain.map(hashRecoveryCode) },
    });
    return { recoveryCodes: plain };
  }
}
