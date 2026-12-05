import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ENTITY_CAPS,
  ENTITY_KINDS,
  EntityKind,
  EntityQueryFilter,
  MODEL_MAP,
  QueryResultItem,
  TERMINAL_STATUSES,
} from './entity-query.types';

export interface QueryContext {
  userId: string;
  role: string;
}

/**
 * 实体结构化查询执行层（2026-12-05）。
 *
 * DSL 与（后续的）LLM 意图映射共用本层——只有这里能拼 where，
 * 保证权限、字段能力、终态定义只有一份实现。
 *
 * 安全：
 * - 强制 workspaceId；非 ADMIN 叠加团队隔离（与 SearchService 同口径）
 * - 字段能力矩阵：实体不支持的维度跳过并写 warning，不静默忽略
 * - limit 硬上限 100，text 长度在 DTO 限制
 */
@Injectable()
export class EntityQueryService {
  private readonly logger = new Logger(EntityQueryService.name);

  constructor(private readonly prisma: PrismaService) {}

  async run(
    workspaceId: string,
    filter: EntityQueryFilter,
    ctx: QueryContext,
  ): Promise<{
    total: number;
    items: QueryResultItem[];
    warnings: string[];
    appliedFilter: EntityQueryFilter;
  }> {
    const warnings: string[] = [];
    const limit = this.clamp(filter.limit ?? 20, 1, 100);

    const requested = filter.entityTypes?.length ? filter.entityTypes : ENTITY_KINDS;
    const types = requested.filter((t) => ENTITY_KINDS.includes(t));

    const assigneeId = await this.resolveAssignee(
      workspaceId,
      filter.assignee,
      ctx.userId,
      warnings,
    );
    const teamWhere = await this.buildTeamFilter(workspaceId, ctx);

    const today = this.startOfTodayUtc();
    const items: QueryResultItem[] = [];
    let total = 0;

    for (const type of types) {
      const caps = ENTITY_CAPS[type];
      const where: any = { workspaceId, deletedAt: null };

      if (teamWhere) where.AND = [teamWhere];

      // 语义状态
      if (filter.state === 'open') {
        where.status = { notIn: TERMINAL_STATUSES[type] };
      } else if (filter.state === 'done') {
        where.status = { in: TERMINAL_STATUSES[type] };
      } else if (filter.state === 'blocked') {
        if (type !== 'STORY') {
          warnings.push(`${type} 没有 BLOCKED 状态，已跳过该实体`);
          continue;
        }
        where.status = 'BLOCKED';
      }

      // 显式状态优先
      if (filter.status?.length) where.status = { in: filter.status };

      // 逾期：dueDate < 今天，且（未显式指定状态时）排除终态
      if (filter.overdue) {
        if (!caps.due) {
          warnings.push(`${type} 没有到期日字段，已跳过该实体`);
          continue;
        }
        where.dueDate = { ...(where.dueDate ?? {}), lt: today };
        if (!filter.status?.length && !filter.state) {
          where.status = { notIn: TERMINAL_STATUSES[type] };
        }
      }

      // 未来 N 天内到期（含今天）
      if (filter.dueWithinDays) {
        if (!caps.due) {
          warnings.push(`${type} 没有到期日字段，已跳过该实体`);
          continue;
        }
        const end = new Date(today.getTime() + filter.dueWithinDays * 86_400_000);
        where.dueDate = { ...(where.dueDate ?? {}), gte: today, lte: end };
      }

      if (filter.updatedWithinDays) {
        where.updatedAt = { gte: new Date(Date.now() - filter.updatedWithinDays * 86_400_000) };
      }

      if (filter.priority?.length) {
        if (!caps.priority) {
          warnings.push(`${type} 没有优先级字段，已跳过该实体`);
          continue;
        }
        where.priority = { in: filter.priority };
      }

      if (filter.severity?.length) {
        if (!caps.severity) {
          warnings.push(`${type} 没有严重度字段，已跳过该实体`);
          continue;
        }
        where.severity = { in: filter.severity };
      }

      if (filter.text) {
        const textWhere = [
          { title: { contains: filter.text, mode: 'insensitive' } },
          { code: { contains: filter.text, mode: 'insensitive' } },
        ];
        where.OR = textWhere;
      }

      if (assigneeId) where.assigneeId = assigneeId;

      const select: any = {
        id: true,
        code: true,
        title: true,
        status: true,
        assigneeId: true,
        assigneeName: true,
        updatedAt: true,
      };
      if (caps.due) select.dueDate = true;
      if (caps.priority) select.priority = true;
      if (caps.severity) select.severity = true;

      const delegate = (this.prisma as any)[MODEL_MAP[type]];
      const orderBy = this.orderByFor(type, filter.sort);

      try {
        const [count, rows] = await Promise.all([
          delegate.count({ where }),
          delegate.findMany({ where, select, orderBy, take: limit }),
        ]);
        total += count;
        for (const r of rows as any[]) {
          items.push(this.toItem(type, r));
        }
      } catch (e) {
        this.logger.warn(`query ${type} failed: ${(e as Error)?.message}`);
        warnings.push(`${type} 查询失败，已跳过`);
      }
    }

    const sorted = this.sortItems(items, filter.sort);
    return {
      total,
      items: sorted.slice(0, limit),
      warnings,
      appliedFilter: filter,
    };
  }

  // ===== 内部 =====

  private async resolveAssignee(
    workspaceId: string,
    assignee: string | undefined,
    currentUserId: string,
    warnings: string[],
  ): Promise<string | undefined> {
    if (!assignee) return undefined;
    const value = assignee.trim();

    if (value.toLowerCase() === 'me') return currentUserId;

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuid.test(value)) return value;

    if (value.includes('@')) {
      const user = await this.prisma.user.findFirst({
        where: { email: value, workspaceMembers: { some: { workspaceId } } },
        select: { id: true },
      });
      if (!user) {
        warnings.push(`负责人邮箱不在本工作区：${value}`);
        return undefined;
      }
      return user.id;
    }

    warnings.push(`负责人只支持 me / 用户ID / 邮箱（名字可能有重名），已忽略：${value}`);
    return undefined;
  }

  private async buildTeamFilter(
    workspaceId: string,
    ctx: QueryContext,
  ): Promise<{ OR: Array<{ teamId: null } | { teamId: { in: string[] } }> } | undefined> {
    if (ctx.role === 'ADMIN') return undefined;
    const memberships = await this.prisma.teamMember.findMany({
      where: { team: { workspaceId }, userId: ctx.userId },
      select: { teamId: true },
    });
    return { OR: [{ teamId: null }, { teamId: { in: memberships.map((m) => m.teamId) } }] };
  }

  private orderByFor(type: EntityKind, sort: EntityQueryFilter['sort']): any {
    const caps = ENTITY_CAPS[type];
    if (sort === 'dueDate' && caps.due) {
      return [{ dueDate: { sort: 'asc', nulls: 'last' } }, { updatedAt: 'desc' }];
    }
    if (sort === 'priority' && caps.priority) {
      return [{ priority: 'asc' }, { updatedAt: 'desc' }];
    }
    return [{ updatedAt: 'desc' }];
  }

  private sortItems(items: QueryResultItem[], sort: EntityQueryFilter['sort']): QueryResultItem[] {
    if (sort === 'dueDate') {
      return [...items].sort((a, b) => {
        if (a.dueDate === b.dueDate) return b.updatedAt.localeCompare(a.updatedAt);
        if (!a.dueDate) return 1;
        if (!b.dueDate) return -1;
        return a.dueDate.localeCompare(b.dueDate);
      });
    }
    if (sort === 'priority') {
      return [...items].sort((a, b) => {
        const pa = a.priority ?? 'P9';
        const pb = b.priority ?? 'P9';
        if (pa === pb) return b.updatedAt.localeCompare(a.updatedAt);
        return pa.localeCompare(pb);
      });
    }
    return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private toItem(type: EntityKind, row: any): QueryResultItem {
    return {
      entityType: type,
      id: row.id,
      code: row.code ?? null,
      title: row.title,
      status: row.status,
      assigneeId: row.assigneeId ?? null,
      assigneeName: row.assigneeName ?? null,
      dueDate: row.dueDate ? new Date(row.dueDate).toISOString().slice(0, 10) : null,
      ...(row.priority !== undefined ? { priority: row.priority } : {}),
      ...(row.severity !== undefined ? { severity: row.severity } : {}),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  /** 逾期判定基准：当天 00:00 UTC（dueDate 是 date-only） */
  private startOfTodayUtc(): Date {
    return new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  }

  private clamp(v: number, min: number, max: number): number {
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, Math.floor(v)));
  }
}
