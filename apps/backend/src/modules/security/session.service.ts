import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { SecurityPolicy } from './security-policy.service';

/**
 * 会话管理（等保 8.1.4.3：空闲超时、绝对超时、主动注销）
 *
 * 为什么不用"只靠 access token 短有效期"：
 * - JWT 一旦签发就无法撤回，管理员禁用账号要等 token 过期才生效（现已用 active 复查缓解）
 * - 等保要求的是"会话"层面的控制：空闲 N 分钟必须断，单次会话最多 N 小时
 * 做法：签发 token 时带 sid，每次请求查会话状态；lastSeenAt 写入做节流（默认 60s 一次），
 * 避免每个请求都写库。
 */

const TOUCH_THROTTLE_MS = 60_000;

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  /** sessionId -> 最后一次写库时间（进程内节流；多实例只会多写几次，不影响正确性） */
  private readonly lastTouch = new Map<string, number>();

  constructor(private prisma: PrismaService) {}

  async create(
    userId: string,
    meta: { ip?: string | null; userAgent?: string | null; mfaVerified?: boolean },
  ): Promise<string> {
    const s = await this.prisma.session.create({
      data: {
        userId,
        ip: meta.ip ?? null,
        userAgent: (meta.userAgent ?? '').slice(0, 400) || null,
        mfaVerified: meta.mfaVerified === true,
      },
      select: { id: true },
    });
    return s.id;
  }

  /**
   * 校验会话是否仍然有效，并在通过时刷新 lastSeenAt。
   * 失效原因（过期/撤销）会顺手把 revokedAt 写上，便于审计与后台查看。
   */
  async validate(sessionId: string, policy: SecurityPolicy): Promise<boolean> {
    if (!sessionId) return false;
    const s = await this.prisma.session.findUnique({ where: { id: sessionId } });
    if (!s || s.revokedAt) return false;

    const now = Date.now();
    const idleMs = policy.session.idleMinutes * 60_000;
    const absoluteMs = policy.session.absoluteHours * 60 * 60_000;

    if (now - s.createdAt.getTime() > absoluteMs) {
      await this.revoke(sessionId, 'ABSOLUTE_TIMEOUT');
      return false;
    }
    if (now - s.lastSeenAt.getTime() > idleMs) {
      await this.revoke(sessionId, 'IDLE_TIMEOUT');
      return false;
    }

    const last = this.lastTouch.get(sessionId) ?? 0;
    if (now - last > TOUCH_THROTTLE_MS) {
      this.lastTouch.set(sessionId, now);
      // 失败不影响鉴权结果：touch 只是刷新活跃时间
      this.prisma.session
        .update({ where: { id: sessionId }, data: { lastSeenAt: new Date(now) } })
        .catch(() => undefined);
    }
    return true;
  }

  async revoke(sessionId: string, reason?: string): Promise<void> {
    if (!sessionId) return;
    this.lastTouch.delete(sessionId);
    await this.prisma.session
      .updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      .catch((e) => this.logger.warn('revoke session failed: ' + (e as Error).message));
    if (reason) {
      this.logger.debug(`session ${sessionId} revoked: ${reason}`);
    }
  }

  /** 改密/禁用账号/重置口令时调用：踢掉该用户全部会话 */
  async revokeAllForUser(userId: string): Promise<number> {
    const sessions = await this.prisma.session.findMany({
      where: { userId, revokedAt: null },
      select: { id: true },
    });
    const res = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    // 只清该用户的节流缓存（此前是清空整张表，会让其他用户的 touch 频率变高）
    for (const s of sessions) this.lastTouch.delete(s.id);
    return res.count;
  }

  /** 当前用户的活跃会话（安全设置页展示，不含 token 本身） */
  async listActive(userId: string, policy: SecurityPolicy) {
    const now = Date.now();
    const rows = await this.prisma.session.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastSeenAt: 'desc' },
      take: 50,
      select: { id: true, ip: true, userAgent: true, mfaVerified: true, createdAt: true, lastSeenAt: true },
    });
    const idleMs = policy.session.idleMinutes * 60_000;
    const absoluteMs = policy.session.absoluteHours * 60 * 60_000;
    return rows
      .filter((r) => now - r.lastSeenAt.getTime() <= idleMs && now - r.createdAt.getTime() <= absoluteMs)
      .map((r) => ({ ...r, current: false }));
  }

  /** 定期清理：撤销超过 30 天的会话记录（审计另有留痕，不必长期保留） */
  async purgeStale(days = 30): Promise<number> {
    const before = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const res = await this.prisma.session.deleteMany({
      where: { OR: [{ createdAt: { lt: before } }, { revokedAt: { lt: before } }] },
    });
    return res.count;
  }

  /**
   * 每日清理（03:30）。
   * 没有这个定时任务的话，sessions 表只增不减 —— 每次登录/刷新都会写一行，
   * 一年下来几十万行，校验会话的 findUnique 会慢慢变慢。
   */
  @Cron('0 30 3 * * *')
  async cleanupJob(): Promise<void> {
    try {
      const n = await this.purgeStale(30);
      if (n > 0) this.logger.log(`purged ${n} stale sessions`);
    } catch (e) {
      this.logger.warn('session cleanup failed: ' + (e as Error).message);
    }
  }
}
