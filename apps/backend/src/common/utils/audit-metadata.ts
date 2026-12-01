/**
 * 审计日志 metadata 的摘要化（2026-11-30）。
 *
 * 背景：任务描述升级富文本后，一次「改了带截图描述」的更新会把
 * 变更前后的完整 HTML（含 base64 图片）一起写进 activities.metadata：
 *   { changes: { description: { old: "<p><img src=data:image/jpeg;base64,...>", new: ... } } }
 * 单条活动记录就能有几百 KB，历史时间线也会把标签原文展示给用户。
 *
 * 这里在写入前统一收敛：
 *  - base64 data URI → [图片]
 *  - HTML → 去标签纯文本，截断 300 字
 *  - 其它超长字符串同样截断
 * 结构（数组/嵌套对象）保持不变，前端不需要改解析逻辑。
 */

const MAX_AUDIT_TEXT = 300;
const MAX_DEPTH = 5;
const DATA_URI_RE = /data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const HTML_TAG_RE = /<[a-z][\s\S]*>/i;

/** 可安全落库的 JSON 值（结构同 Prisma.InputJsonValue，但允许 null） */
export type AuditJson = string | number | boolean | null | AuditJson[] | { [key: string]: AuditJson };

function stripHtml(value: string): string {
  return value
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function summarizeString(value: string): string {
  const withoutDataUri = value.replace(DATA_URI_RE, '[图片]');
  const text = HTML_TAG_RE.test(withoutDataUri) ? stripHtml(withoutDataUri) : withoutDataUri;
  return text.length > MAX_AUDIT_TEXT ? `${text.slice(0, MAX_AUDIT_TEXT)}…` : text;
}

function summarize(value: unknown, depth: number): AuditJson {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return summarizeString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth >= MAX_DEPTH) return '[内容过长已截断]';
  if (Array.isArray(value)) return value.map((item) => summarize(item, depth + 1));
  if (typeof value === 'object') {
    const result: Record<string, AuditJson> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = summarize(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

/** 把任意 metadata 收敛成可安全落库的小体积 JSON */
export function summarizeMetadata(metadata: unknown): AuditJson | undefined {
  if (metadata === undefined) return undefined;
  return summarize(metadata, 0);
}
