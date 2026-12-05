import {
  ENTITY_KINDS,
  EntityKind,
  EntityQueryFilter,
  QueryState,
  QuerySort,
} from './entity-query.types';
import { SUPPORT_SEVERITIES } from '../../common/constants/entity-statuses';

/**
 * 查询 DSL 解析器（2026-12-05）。
 *
 * 语法：空格分隔的 token；`key:value` 为过滤条件，其余为关键词。
 *   is:open assignee:me overdue:true type:story 登录
 *
 * 原则：解析失败不猜——未知字段/非法值直接进 errors，由前端展示。
 */

export interface ParsedDsl {
  filter: EntityQueryFilter;
  errors: string[];
}

const KNOWN_KEYS = [
  'is',
  'type',
  'status',
  'assignee',
  'overdue',
  'priority',
  'severity',
  'due',
  'updated',
  'limit',
  'sort',
];

const PRIORITIES = ['P1', 'P2', 'P3', 'P4', 'P5'];
const SORTS: QuerySort[] = ['dueDate', 'updatedAt', 'priority'];

function splitList(value: string): string[] {
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

export function parseDsl(input: string): ParsedDsl {
  const filter: EntityQueryFilter = {};
  const errors: string[] = [];
  const terms: string[] = [];

  const tokens = String(input ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  for (const token of tokens) {
    const idx = token.indexOf(':');
    // 无冒号，或冒号在末尾（"http:" 之类）→ 当关键词
    if (idx <= 0 || idx === token.length - 1) {
      terms.push(token);
      continue;
    }

    const key = token.slice(0, idx).toLowerCase();
    const raw = token.slice(idx + 1).trim();
    if (!raw) {
      terms.push(token);
      continue;
    }

    if (!KNOWN_KEYS.includes(key)) {
      errors.push(`未知字段「${key}」，支持：${KNOWN_KEYS.join(' / ')}`);
      continue;
    }

    switch (key) {
      case 'is': {
        const v = raw.toLowerCase();
        if (v !== 'open' && v !== 'done' && v !== 'blocked') {
          errors.push(`is 只支持 open / done / blocked，收到「${raw}」`);
          break;
        }
        filter.state = v as QueryState;
        break;
      }
      case 'type': {
        const types = splitList(raw.toUpperCase()) as EntityKind[];
        const bad = types.filter((t) => !ENTITY_KINDS.includes(t));
        if (bad.length) errors.push(`未知实体类型「${bad.join(',')}」`);
        const ok = types.filter((t) => ENTITY_KINDS.includes(t));
        if (ok.length) filter.entityTypes = ok;
        break;
      }
      case 'status': {
        const statuses = splitList(raw.toUpperCase());
        if (statuses.length) filter.status = statuses;
        break;
      }
      case 'assignee': {
        filter.assignee = raw;
        break;
      }
      case 'overdue': {
        const v = raw.toLowerCase();
        if (v === 'true' || v === '1') filter.overdue = true;
        else if (v === 'false' || v === '0') filter.overdue = false;
        else errors.push(`overdue 只支持 true / false，收到「${raw}」`);
        break;
      }
      case 'priority': {
        const ps = splitList(raw.toUpperCase());
        const bad = ps.filter((p) => !PRIORITIES.includes(p));
        if (bad.length) errors.push(`未知优先级「${bad.join(',')}」，支持 P1–P5`);
        const ok = ps.filter((p) => PRIORITIES.includes(p));
        if (ok.length) filter.priority = ok;
        break;
      }
      case 'severity': {
        const ss = splitList(raw.toUpperCase());
        const allowed = SUPPORT_SEVERITIES as readonly string[];
        const bad = ss.filter((s) => !allowed.includes(s));
        if (bad.length) errors.push(`未知严重度「${bad.join(',')}」`);
        const ok = ss.filter((s) => allowed.includes(s));
        if (ok.length) filter.severity = ok;
        break;
      }
      case 'due': {
        const m = raw.match(/^(\d+)d$/i);
        if (!m) {
          errors.push(`due 只支持 N天 格式（如 due:7d）`);
          break;
        }
        filter.dueWithinDays = Number(m[1]);
        break;
      }
      case 'updated': {
        const m = raw.match(/^(\d+)d$/i);
        if (!m) {
          errors.push(`updated 只支持 N天 格式（如 updated:14d）`);
          break;
        }
        filter.updatedWithinDays = Number(m[1]);
        break;
      }
      case 'limit': {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 1 || n > 100) {
          errors.push(`limit 需在 1–100 之间`);
          break;
        }
        filter.limit = Math.floor(n);
        break;
      }
      case 'sort': {
        const s = raw.toLowerCase() as QuerySort;
        if (!SORTS.includes(s)) {
          errors.push(`sort 只支持 ${SORTS.join(' / ')}`);
          break;
        }
        filter.sort = s;
        break;
      }
    }
  }

  if (terms.length) filter.text = terms.join(' ');

  return { filter, errors };
}
