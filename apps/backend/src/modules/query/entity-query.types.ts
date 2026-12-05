/**
 * 实体查询 DSL 的类型与能力矩阵（2026-12-05）。
 *
 * 设计原则：
 * - 字段白名单 + 实体能力矩阵，不支持的维度显式跳过并告知，绝不静默忽略
 * - 状态白名单引用 common/constants/entity-statuses.ts，不另写一份
 */

export type EntityKind = 'STORY' | 'FEATURE' | 'SUPPORT' | 'IDEA';

export const ENTITY_KINDS: EntityKind[] = ['STORY', 'FEATURE', 'SUPPORT', 'IDEA'];

/** 各实体的「终态」：is:done 命中，is:open 排除 */
export const TERMINAL_STATUSES: Record<EntityKind, string[]> = {
  STORY: ['DONE'],
  // Support 只有 CLOSED 算完成：IN_REVIEW / IN_PROGRESS 仍是未完成（2026-12-05 老板确认）
  SUPPORT: ['CLOSED'],
  FEATURE: ['CLOSED'],
  IDEA: ['SHIPPED', 'REJECTED', 'ALREADY_EXISTING', 'DUPLICATED'],
};

/** 字段能力：决定某实体能否参与该维度的过滤 */
export const ENTITY_CAPS: Record<
  EntityKind,
  { due: boolean; priority: boolean; severity: boolean }
> = {
  STORY: { due: true, priority: true, severity: false },
  FEATURE: { due: true, priority: true, severity: false },
  SUPPORT: { due: true, priority: false, severity: true },
  // Idea 没有 dueDate / priority
  IDEA: { due: false, priority: false, severity: false },
};

export const MODEL_MAP: Record<EntityKind, string> = {
  STORY: 'story',
  FEATURE: 'feature',
  SUPPORT: 'support',
  IDEA: 'idea',
};

export type QueryState = 'open' | 'done' | 'blocked';
export type QuerySort = 'dueDate' | 'updatedAt' | 'priority';

export interface EntityQueryFilter {
  entityTypes?: EntityKind[];
  /** 语义化状态：open = 非终态；done = 终态；blocked = 仅 Story */
  state?: QueryState;
  /** 显式状态（优先于 state） */
  status?: string[];
  /** me / 用户 UUID / 邮箱 */
  assignee?: string;
  overdue?: boolean;
  dueWithinDays?: number;
  updatedWithinDays?: number;
  priority?: string[];
  severity?: string[];
  text?: string;
  limit?: number;
  sort?: QuerySort;
}

export interface QueryResultItem {
  entityType: EntityKind;
  id: string;
  code: string | null;
  title: string;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  priority?: string;
  severity?: string | null;
  updatedAt: string;
}
