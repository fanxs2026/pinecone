import { Injectable, NotFoundException, ForbiddenException, ConflictException } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { SessionService } from '../security/session.service';
import { AuditService } from '../audit/audit.service';
import { getEffectiveRegistrationMode } from '../../common/config/registration-mode';
import { isPlatformAdmin } from '../../common/config/platform-admin';
import { AddWhitelistDto, CreateInviteCodeDto, UpdateInviteCodeDto } from './dto/registration-admin.dto';

/**
 * 注册控制管理（白名单 + 邀请码）。
 * 权限：仅 REGISTRATION_ADMIN_EMAILS 中列出的用户（逗号分隔邮箱）可操作。
 * 未配置时默认仅第一个注册用户？不——未配置则禁止管理（安全默认）。
 */
@Injectable()
export class RegistrationAdminService {
  constructor(
    private prisma: PrismaService,
    private sessionService: SessionService,
    private audit: AuditService,
  ) {}

  private isAdmin(user: { id: string; email: string; isSystemAdmin?: boolean }): boolean {
    // 数据库标记（首个注册用户自动授予）或 env 邮箱名单，任一成立即可
    return isPlatformAdmin(user);
  }

  assertAdmin(user: { id: string; email: string }) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException('You are not authorized to manage registration');
    }
  }

  getMode(): string {
    // P1-2/F-005：与 auth 共用 fail-closed helper，避免管理端显示与实际注册策略不一致
    return getEffectiveRegistrationMode();
  }

  // ── 白名单 ──
  async listWhitelist(page = 1, pageSize = 15, search = '') {
    const where = search
      ? { OR: [{ email: { contains: search, mode: 'insensitive' as const } }, { note: { contains: search, mode: 'insensitive' as const } }] }
      : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.registrationWhitelist.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.registrationWhitelist.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async addWhitelist(dto: AddWhitelistDto, userId: string) {
    const email = dto.email.toLowerCase();
    const existing = await this.prisma.registrationWhitelist.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Email already whitelisted');
    return this.prisma.registrationWhitelist.create({
      data: { email, note: dto.note, createdById: userId },
    });
  }

  async removeWhitelist(id: string) {
    const existing = await this.prisma.registrationWhitelist.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('Whitelist entry not found');
    await this.prisma.registrationWhitelist.delete({ where: { id } });
    return { success: true };
  }

  // ── 邀请码 ──
  async listInviteCodes(page = 1, pageSize = 15, search = '') {
    const where = search
      ? { OR: [{ code: { contains: search, mode: 'insensitive' as const } }, { note: { contains: search, mode: 'insensitive' as const } }] }
      : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.inviteCode.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.inviteCode.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async createInviteCode(dto: CreateInviteCodeDto, userId: string) {
    const code = dto.code?.trim() || randomBytes(5).toString('hex').toUpperCase();
    const existing = await this.prisma.inviteCode.findUnique({ where: { code } });
    if (existing) throw new ConflictException('Invite code already exists');
    return this.prisma.inviteCode.create({
      data: {
        code,
        note: dto.note,
        maxUses: dto.maxUses || 1,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        createdById: userId,
      },
    });
  }

  async updateInviteCode(id: string, dto: UpdateInviteCodeDto) {
    const invite = await this.prisma.inviteCode.findUnique({ where: { id } });
    if (!invite) throw new NotFoundException('Invite code not found');
    const data: any = {};
    if (dto.active !== undefined) data.active = dto.active;
    if (dto.maxUses !== undefined) data.maxUses = dto.maxUses;
    if (dto.expiresAt !== undefined) data.expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    return this.prisma.inviteCode.update({ where: { id }, data });
  }

  async deleteInviteCode(id: string) {
    const existing = await this.prisma.inviteCode.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('Invite code not found');
    await this.prisma.inviteCode.delete({ where: { id } });
    return { success: true };
  }

  // ── 用户管理（禁用/启用）──
  async listUsers(page = 1, pageSize = 15, search = '') {
    const where = search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' as const } },
            { name: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};
    const select = {
      id: true,
      email: true,
      name: true,
      active: true,
      // 供管理面展示"该用户是否已绑双因子"，从而决定要不要给「重置 MFA」按钮
      totpEnabled: true,
      createdAt: true,
      _count: { select: { workspaceMembers: true, createdIdeas: true } },
    } as const;
    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        select,
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  async setUserActive(userId: string, active: boolean, operatorId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (userId === operatorId && !active) {
      throw new ForbiddenException('You cannot disable your own account');
    }
    return this.prisma.user.update({
      where: { id: userId },
      data: { active },
      select: { id: true, email: true, name: true, active: true },
    });
  }

  /**
   * 平台管理员重置某用户的 TOTP 双因子（换手机、验证器丢失、恢复码也用完时的唯一出路）。
   *
   * 三个动作缺一不可：
   * 1. 清空 totpSecret / 恢复码 → 该用户下次登录只用密码
   * 2. **撤销该用户全部会话** → 重置是安全事件，旧登录态一律失效，防止"被重置的正是攻击者会话"
   * 3. 写审计 → 谁在什么时候重置了谁，测评时要能查
   */
  async resetUserMfa(userId: string, operatorId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, totpEnabled: true },
    });
    if (!user) throw new NotFoundException('User not found');

    if (!user.totpEnabled) {
      // 幂等：没绑定的用户重复点也不报错，前端只提示"本来就未启用"
      return { ok: true, alreadyDisabled: true, revokedSessions: 0 };
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        totpEnabled: false,
        totpSecret: null,
        totpRecoveryCodes: [],
        totpEnrolledAt: null,
      },
    });

    const revokedSessions = await this.sessionService.revokeAllForUser(userId);

    await this.audit.log({
      action: 'MFA_RESET_BY_ADMIN',
      category: 'ADMIN',
      actorId: operatorId,
      targetType: 'USER',
      targetId: userId,
      detail: { targetEmail: user.email, revokedSessions },
    });

    return { ok: true, alreadyDisabled: false, revokedSessions };
  }
}
