import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PrismaService } from '../../prisma/prisma.service';
import { POLICY_SETTING_KEY, SecurityPolicyService } from '../security/security-policy.service';

/**
 * 审计日志（三级等保 8.1.4.3 / 8.1.4.4）
 *
 * 三条硬要求，对应三处实现：
 * 1. **独立留存**：单独的 audit_logs 表，只追加（业务代码永不 update/delete 单条），
 *    并按日归档成 JSONL 落盘（data/audit/），便于外部备份/审计取证。
 * 2. **防删改**：哈希链。每条记录 = sha256(前一条 hash + 本条规范化内容)，
 *    任何中间行被改/删，`verifyChain()` 立刻能定位到断点。写入用 PostgreSQL
 *    advisory lock 串行化，避免并发插入分叉。
 * 3. **留存 ≥ 6 个月**：retentionDays 默认 180，由策略控制；清理前必须先归档。
 *
 * 设计取舍：审计写入失败**不阻断业务**（登录不该因为审计表满而失败），
 * 但会打 error 日志；同时 verifyChain 能发现"链断了"，不会静默丢证据。
 */

// advisory lock 键。用 number 而不是 BigInt：Prisma 的 $queryRaw 参数序列化对 BigInt 支持不稳，
// 之前传 BigInt 会让整条审计写入静默失败（外层 catch 吞掉后只剩一行空 message）。
const CHAIN_LOCK_KEY = 981237461;
const ANCHOR_KEY = 'audit.chainAnchor';
// 与 kb-collab 保持一致：落盘目录基于项目根，而不是 process.cwd()。
// 便携包/dev 两种启动方式的 cwd 不同，用 cwd 会让归档文件散落在 apps/backend/data 下。
const PROJECT_ROOT = resolve(__dirname, '../../../../../');
const ARCHIVE_DIR = process.env.AUDIT_ARCHIVE_DIR || join(PROJECT_ROOT, 'data', 'audit');

export type AuditCategory = 'AUTH' | 'ADMIN' | 'DATA' | 'SYSTEM';
export type AuditResult = 'SUCCESS' | 'FAILURE';

export interface AuditEntry {
  action: string;
  category?: AuditCategory;
  actorId?: string | null;
  actorEmail?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  result?: AuditResult;
  ip?: string | null;
  userAgent?: string | null;
  detail?: Record<string, unknown> | null;
}

/** 键序稳定的 JSON 序列化 —— 否则同一份 detail 换个插入顺序就算出不同 hash */
function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function payloadOf(row: {
  at: Date;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  category: string;
  targetType: string | null;
  targetId: string | null;
  result: string;
  ip: string | null;
  detail: unknown;
}): string {
  return [
    row.at.toISOString(),
    row.actorId ?? '',
    row.actorEmail ?? '',
    row.action,
    row.category,
    row.targetType ?? '',
    row.targetId ?? '',
    row.result,
    row.ip ?? '',
    stableStringify(row.detail ?? null),
  ].join('|');
}

export function computeAuditHash(
  prevHash: string | null,
  row: Parameters<typeof payloadOf>[0],
): string {
  return sha256((prevHash ?? '') + '#' + payloadOf(row));
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  /** 审计写入失败累计次数（2026-12-05 审计 P3-7）：进程级指标，供日志与运维观测 */
  private failures = 0;

  /** 累计丢失的审计条数（0 表示健康；>0 应告警——等保场景下审计缺口需可发现） */
  getFailureCount(): number {
    return this.failures;
  }

  constructor(
    private prisma: PrismaService,
    private policy: SecurityPolicyService,
  ) {}

  /**
   * 写一条审计记录。
   * 用事务 + advisory lock 保证「读链尾 → 算 hash → 插入」不被并发打断。
   */
  async log(entry: AuditEntry): Promise<void> {
    try {
      const at = new Date();
      const row = {
        at,
        actorId: entry.actorId ?? null,
        actorEmail: entry.actorEmail ?? null,
        action: entry.action,
        category: entry.category ?? 'AUTH',
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        result: entry.result ?? 'SUCCESS',
        ip: entry.ip ?? null,
        detail: entry.detail ?? null,
      };

      await this.prisma.$transaction(async (tx) => {
        // 串行化链尾写入（事务级锁，提交即释放）。
        // 用 $executeRaw 而不是 $queryRaw：pg_advisory_xact_lock 返回 void，
        // $queryRaw 会尝试反序列化该列并报 UnsupportedNativeDataType（P2010），
        // 而 executeRaw 只取影响行数，正好绕开。
        // 参数必须 $1::bigint：另一个重载是 (int,int)，单传 int4 会"函数不存在"。
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1::bigint)', CHAIN_LOCK_KEY);
        const tail = await tx.auditLog.findFirst({
          orderBy: { seq: 'desc' },
          select: { hash: true },
        });
        const prevHash = tail?.hash ?? null;
        const hash = computeAuditHash(prevHash, row);
        await tx.auditLog.create({
          data: {
            ...row,
            detail: (row.detail ?? undefined) as never,
            userAgent: (entry.userAgent ?? '').slice(0, 400) || null,
            prevHash,
            hash,
          },
        });
      });
    } catch (e) {
      // 不抛：审计失败不能让登录/改密挂掉，但必须在服务端日志里留证据
      // 且要能看出「累计丢了多少条」——只打单条 message 时，链路上丢几十条也毫无迹象。
      this.failures += 1;
      // 注意把 code/meta 一起打出来——Prisma 错误的 message 常为空串，只打 message 等于没打。
      const err = e as { message?: string; code?: string; meta?: unknown };
      this.logger.error(
        'audit log write failed (累计=' +
          this.failures +
          '): action=' +
          entry.action +
          ' code=' +
          (err?.code ?? '-') +
          ' msg=' +
          (err?.message || String(e)) +
          (err?.meta ? ' meta=' + JSON.stringify(err.meta) : ''),
      );
    }
  }

  /** 分页查询（管理面） */
  async list(params: {
    category?: string;
    action?: string;
    actorId?: string;
    result?: string;
    from?: Date;
    to?: Date;
    skip?: number;
    take?: number;
  }) {
    const where: Record<string, unknown> = {};
    if (params.category) where.category = params.category;
    if (params.action) where.action = params.action;
    if (params.actorId) where.actorId = params.actorId;
    if (params.result) where.result = params.result;
    if (params.from || params.to) {
      where.at = {
        ...(params.from ? { gte: params.from } : {}),
        ...(params.to ? { lte: params.to } : {}),
      };
    }
    const take = Math.min(Math.max(params.take ?? 50, 1), 200);
    const skip = Math.max(params.skip ?? 0, 0);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { seq: 'desc' },
        skip,
        take,
        select: {
          id: true, seq: true, at: true, actorId: true, actorEmail: true,
          action: true, category: true, targetType: true, targetId: true,
          result: true, ip: true, detail: true,
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, skip, take };
  }

  /**
   * 校验哈希链完整性。
   * 归档删除旧记录后，链的起点由 settings 里的 anchor 决定（anchor = 最后一条被归档记录）。
   * 返回第一个断点，便于取证时定位。
   */
  async verifyChain(batchSize = 2000): Promise<{
    ok: boolean;
    checked: number;
    brokenAtSeq?: number;
    reason?: string;
  }> {
    const anchor = await this.readAnchor();
    let cursorSeq = anchor?.seq ?? 0;
    let prevHash: string | null = anchor?.hash ?? null;
    let checked = 0;

    for (;;) {
      const rows = await this.prisma.auditLog.findMany({
        where: { seq: { gt: cursorSeq } },
        orderBy: { seq: 'asc' },
        take: batchSize,
      });
      if (rows.length === 0) break;

      for (const r of rows) {
        if (r.prevHash !== prevHash) {
          return { ok: false, checked, brokenAtSeq: r.seq, reason: 'BROKEN_LINK' };
        }
        const expected = computeAuditHash(prevHash, {
          at: r.at,
          actorId: r.actorId,
          actorEmail: r.actorEmail,
          action: r.action,
          category: r.category,
          targetType: r.targetType,
          targetId: r.targetId,
          result: r.result,
          ip: r.ip,
          detail: r.detail,
        });
        if (expected !== r.hash) {
          return { ok: false, checked, brokenAtSeq: r.seq, reason: 'HASH_MISMATCH' };
        }
        prevHash = r.hash;
        cursorSeq = r.seq;
        checked++;
      }
      if (rows.length < batchSize) break;
    }
    return { ok: true, checked };
  }

  private async readAnchor(): Promise<{ seq: number; hash: string } | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: ANCHOR_KEY } });
    if (!row) return null;
    try {
      const v = JSON.parse(row.value);
      if (typeof v?.seq === 'number' && typeof v?.hash === 'string') return v;
    } catch {
      /* 损坏视为无 anchor */
    }
    return null;
  }

  private async writeAnchor(seq: number, hash: string): Promise<void> {
    await this.prisma.setting.upsert({
      where: { key: ANCHOR_KEY },
      create: { key: ANCHOR_KEY, value: JSON.stringify({ seq, hash }), isSecret: false },
      update: { value: JSON.stringify({ seq, hash }) },
    });
  }

  /**
   * 每日归档 + 清理（默认 02:15）。
   * 顺序严格是「先落盘 → 再删库 → 再更新 anchor」，任何一步失败都不删数据。
   */
  @Cron('0 15 2 * * *')
  async archiveAndPurge(): Promise<string | undefined> {
    try {
      const policy: { audit: { retentionDays: number } } = await this.policy.getPolicy();
      const keepDays = policy.audit.retentionDays;
      const cutoff = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);

      const stale = await this.prisma.auditLog.findMany({
        where: { at: { lt: cutoff } },
        orderBy: { seq: 'asc' },
      });
      if (stale.length === 0) return;

      mkdirSync(ARCHIVE_DIR, { recursive: true });
      const file = join(ARCHIVE_DIR, `audit-archive-${new Date().toISOString().slice(0, 10)}.jsonl`);
      const lines = stale.map((r) => JSON.stringify({ ...r, at: r.at.toISOString() })).join('\n');
      appendFileSync(file, lines + '\n', 'utf8');

      const last = stale[stale.length - 1];
      await this.prisma.auditLog.deleteMany({ where: { seq: { lte: last.seq }, at: { lt: cutoff } } });
      await this.writeAnchor(last.seq, last.hash);
      this.logger.log(`archived ${stale.length} audit rows -> ${file}, anchor seq=${last.seq}`);
      return file;
    } catch (e) {
      this.logger.error('audit archive failed: ' + (e as Error).message);
      return undefined;
    }
  }

  /** 供测试/运维手动触发：返回归档条数与落盘文件路径 */
  async archiveNow(): Promise<{ archived: number; file?: string }> {
    const before = await this.prisma.auditLog.count();
    const file = await this.archiveAndPurge();
    const after = await this.prisma.auditLog.count();
    return { archived: before - after, ...(file ? { file } : {}) };
  }
}

export { POLICY_SETTING_KEY };
