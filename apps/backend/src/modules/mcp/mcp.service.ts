import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SearchService } from '../search/search.service';
import { KnowledgeBaseService } from '../knowledge-base/knowledge-base.service';
import { EventsService } from '../events/events.service';
import { AuditService } from '../audit/audit.service';
import { publishEntityCreated, publishStatusChanged } from '../../common/entity-events';
import { withCodeRetry } from '../../common/code-generator';
import {
  FEATURE_STATUSES,
  IDEA_STATUSES,
  STORY_STATUSES,
  SUPPORT_STATUSES,
} from '../../common/constants/entity-statuses';

export interface McpContext {
  workspaceId: string;
  actorId: string;
  scopes: string[];
  ip?: string;
  userAgent?: string;
}

/** JSON-RPC 协议级错误（未知方法/非法请求） */
export class JsonRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** 工具级错误：作为 isError 结果返回给模型，而不是协议错误 */
class ToolError extends Error {}

const MCP_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const SERVER_INFO = { name: 'pinecone', version: '1.0.0' };

type ToolScope = 'mcp:read' | 'mcp:write';

interface ToolDef {
  name: string;
  description: string;
  scope: ToolScope;
  inputSchema: Record<string, unknown>;
}

const TOOL_DEFS: ToolDef[] = [
  {
    name: 'search_entities',
    description:
      '在工作区中搜索需求实体（Idea / Feature / Story / Support）。返回编号、标题、状态。用于定位“某个任务/功能/缺陷”。',
    scope: 'mcp:read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '关键词，可为空字符串表示最近更新' },
        types: {
          type: 'array',
          items: { type: 'string', enum: ['IDEA', 'FEATURE', 'STORY', 'SUPPORT'] },
          description: '限定实体类型；不传则全部',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: '返回条数上限，默认 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_entity',
    description: '按 id 读取单个实体的详情（含描述与状态）。',
    scope: 'mcp:read',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['IDEA', 'FEATURE', 'STORY', 'SUPPORT'] },
        id: { type: 'string', description: '实体 UUID' },
      },
      required: ['type', 'id'],
    },
  },
  {
    name: 'search_kb',
    description: '搜索知识库页面，返回标题、slug 与节选。用于回答“文档里怎么写的”。',
    scope: 'mcp:read',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '默认 5' },
      },
      required: ['query'],
    },
  },
  {
    name: 'create_story',
    description:
      '创建任务（Story）。可指定所属功能；不指定时自动归入「MCP 导入」功能。写入操作会记入审计日志。',
    scope: 'mcp:write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '任务标题（≤200 字）' },
        description: { type: 'string', description: '可选描述' },
        featureId: { type: 'string', description: '可选：所属功能 UUID' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_status',
    description:
      '更新实体状态（IDEA / FEATURE / STORY / SUPPORT）。状态值必须在该实体的合法枚举内。写入操作会记入审计日志。',
    scope: 'mcp:write',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['IDEA', 'FEATURE', 'STORY', 'SUPPORT'] },
        id: { type: 'string' },
        status: { type: 'string', description: '目标状态，例如 STORY 的 DONE / IN_PROGRESS' },
      },
      required: ['type', 'id', 'status'],
    },
  },
];

/**
 * MCP Server（2026-12-05，Phase D）。
 *
 * 协议：Streamable HTTP 的无状态单响应模式（JSON-RPC 2.0 over POST）。
 * 支持方法：initialize / notifications/initialized / ping / tools/list / tools/call。
 *
 * 认证：ApiTokenGuard（pc_tok_ 前缀，SHA-256 存储，token 级限流）。
 * 权限：
 * - scope `mcp` 全权限；`mcp:write` 隐含读；`mcp:read` 只读
 * - 写操作额外要求 token 创建者仍是该工作区 MEMBER 及以上
 *
 * 安全：所有查询强制带 workspaceId（token 绑定工作区），
 * 写操作复用 code-generator 与实体事件，且逐次写审计链。
 */
@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly search: SearchService,
    private readonly kb: KnowledgeBaseService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
  ) {}

  /** 处理单条 JSON-RPC 请求。notification 返回 null（调用方回 202）。 */
  async handle(body: any, ctx: McpContext): Promise<any | null> {
    if (Array.isArray(body)) {
      throw new JsonRpcError(-32600, 'Batch requests are not supported');
    }
    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      throw new JsonRpcError(-32600, 'Invalid Request');
    }

    const { id, method, params } = body;

    switch (method) {
      case 'initialize':
        return this.result(id, {
          protocolVersion: this.negotiateProtocol(params?.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            'Pinecone 产品管理平台 MCP Server。先用 search_entities / search_kb 定位内容，写操作前确认目标状态枚举。',
        });

      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return this.result(id, {});

      case 'tools/list':
        return this.result(id, {
          tools: TOOL_DEFS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        });

      case 'tools/call': {
        const name = params?.name;
        const args = params?.arguments ?? {};
        const def = TOOL_DEFS.find((t) => t.name === name);
        if (!def) throw new JsonRpcError(-32602, `Unknown tool: ${String(name)}`);

        try {
          this.assertScope(ctx, def.scope);
          const data = await this.execute(def.name, args, ctx);
          return this.result(id, {
            content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
            isError: false,
          });
        } catch (e) {
          if (e instanceof JsonRpcError) throw e;
          return this.result(id, {
            content: [{ type: 'text', text: (e as Error)?.message ?? 'tool failed' }],
            isError: true,
          });
        }
      }

      default:
        throw new JsonRpcError(-32601, `Method not found: ${method}`);
    }
  }

  private result(id: unknown, result: unknown) {
    return { jsonrpc: '2.0', id: id ?? null, result };
  }

  private negotiateProtocol(requested: unknown): string {
    const v = typeof requested === 'string' ? requested : '';
    return SUPPORTED_PROTOCOLS.includes(v) ? v : MCP_PROTOCOL_VERSION;
  }

  private assertScope(ctx: McpContext, required: ToolScope): void {
    const scopes = ctx.scopes ?? [];
    if (scopes.includes('mcp')) return;
    if (required === 'mcp:read') {
      if (scopes.includes('mcp:read') || scopes.includes('mcp:write')) return;
    } else if (scopes.includes('mcp:write')) {
      return;
    }
    throw new ToolError(
      `当前 API Token 缺少 ${required} 权限（在 设置 → API Token 重新签发并勾选该 scope）`,
    );
  }

  private async resolveRole(ctx: McpContext): Promise<string> {
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId: ctx.workspaceId, userId: ctx.actorId },
      select: { role: true },
    });
    // token 创建者被移出工作区后，token 降级为只读，避免幽灵权限
    return member?.role ?? 'VIEWER';
  }

  private async execute(name: string, args: any, ctx: McpContext): Promise<unknown> {
    switch (name) {
      case 'search_entities':
        return this.searchEntities(args, ctx);
      case 'get_entity':
        return this.getEntity(args, ctx);
      case 'search_kb':
        return this.searchKb(args, ctx);
      case 'create_story':
        return this.createStory(args, ctx);
      case 'update_status':
        return this.updateStatus(args, ctx);
      default:
        throw new ToolError(`Unknown tool: ${name}`);
    }
  }

  // ===== 只读工具 =====

  private async searchEntities(args: any, ctx: McpContext) {
    const query = typeof args.query === 'string' ? args.query : '';
    const limit = this.clampInt(args.limit, 20, 1, 50);
    const types: string[] = Array.isArray(args.types)
      ? args.types.map((t: unknown) => String(t).toUpperCase())
      : [];

    const role = await this.resolveRole(ctx);
    const r = await this.search.globalSearch(ctx.workspaceId, query, {
      userId: ctx.actorId,
      role,
    });
    const results = (r.results ?? [])
      .filter((x: any) => (types.length ? types.includes(x.entityType) : true))
      .slice(0, limit);

    return { query, count: results.length, results };
  }

  private async getEntity(args: any, ctx: McpContext) {
    const type = String(args.type ?? '').toUpperCase();
    const id = String(args.id ?? '');
    if (!id) throw new ToolError('id is required');

    const ws = ctx.workspaceId;
    let row: any = null;
    switch (type) {
      case 'STORY':
        row = await this.prisma.story.findFirst({
          where: { id, workspaceId: ws, deletedAt: null },
          select: {
            id: true,
            code: true,
            title: true,
            status: true,
            priority: true,
            description: true,
            acceptanceCriteria: true,
            featureId: true,
            assigneeName: true,
            updatedAt: true,
          },
        });
        break;
      case 'FEATURE':
        row = await this.prisma.feature.findFirst({
          where: { id, workspaceId: ws, deletedAt: null },
          select: {
            id: true,
            code: true,
            title: true,
            status: true,
            priority: true,
            description: true,
            assigneeName: true,
            updatedAt: true,
          },
        });
        break;
      case 'IDEA':
        row = await this.prisma.idea.findFirst({
          where: { id, workspaceId: ws, deletedAt: null },
          select: {
            id: true,
            code: true,
            title: true,
            status: true,
            category: true,
            description: true,
            updatedAt: true,
          },
        });
        break;
      case 'SUPPORT':
        row = await this.prisma.support.findFirst({
          where: { id, workspaceId: ws, deletedAt: null },
          select: {
            id: true,
            code: true,
            title: true,
            status: true,
            type: true,
            severity: true,
            description: true,
            updatedAt: true,
          },
        });
        break;
      default:
        throw new ToolError(`不支持的实体类型：${type}（仅 IDEA/FEATURE/STORY/SUPPORT）`);
    }

    if (!row) throw new ToolError('实体不存在或不属于当前工作区');
    return row;
  }

  private async searchKb(args: any, ctx: McpContext) {
    const query = String(args.query ?? '').trim();
    if (!query) throw new ToolError('query is required');
    const limit = this.clampInt(args.limit, 5, 1, 20);

    const role = await this.resolveRole(ctx);
    const pages = await this.kb.search(ctx.workspaceId, query, role);
    return (pages ?? []).slice(0, limit).map((p: any) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      excerpt: String(p.contentText ?? '').replace(/\s+/g, ' ').slice(0, 400),
    }));
  }

  // ===== 写工具 =====

  private async createStory(args: any, ctx: McpContext) {
    await this.assertWritable(ctx);

    const title = String(args.title ?? '').trim().slice(0, 200);
    if (!title) throw new ToolError('title is required');
    const description =
      typeof args.description === 'string' ? args.description.slice(0, 8000) : null;

    const feature = await this.ensureFeature(ctx, args.featureId);

    const story = await withCodeRetry(this.prisma, ctx.workspaceId, 'STORY', (code) =>
      this.prisma.story.create({
        data: {
          workspaceId: ctx.workspaceId,
          featureId: feature.id,
          title,
          description,
          code,
          status: 'OPEN',
          priority: 'P3',
          createdById: ctx.actorId,
        },
        select: { id: true, code: true, title: true, status: true },
      }),
    );

    await publishEntityCreated(this.events, ctx.workspaceId, 'STORY', {
      id: story.id,
      code: story.code,
      title: story.title,
    });
    await this.writeAudit(ctx, 'create_story', 'STORY', story.id, {
      code: story.code,
      title,
      featureId: feature.id,
    });

    return { ...story, featureCode: feature.code };
  }

  private async updateStatus(args: any, ctx: McpContext) {
    await this.assertWritable(ctx);

    const type = String(args.type ?? '').toUpperCase();
    const id = String(args.id ?? '');
    const status = String(args.status ?? '').trim().toUpperCase();
    if (!id || !status) throw new ToolError('id and status are required');

    const spec = {
      IDEA: { model: 'idea', statuses: IDEA_STATUSES as readonly string[] },
      FEATURE: { model: 'feature', statuses: FEATURE_STATUSES as readonly string[] },
      STORY: { model: 'story', statuses: STORY_STATUSES as readonly string[] },
      SUPPORT: { model: 'support', statuses: SUPPORT_STATUSES as readonly string[] },
    }[type];

    if (!spec) throw new ToolError(`不支持的实体类型：${type}`);
    if (!spec.statuses.includes(status)) {
      throw new ToolError(`非法的 ${type} 状态「${status}」，允许值：${spec.statuses.join(' / ')}`);
    }

    const delegate = (this.prisma as any)[spec.model];
    const current = await delegate.findFirst({
      where: { id, workspaceId: ctx.workspaceId, deletedAt: null },
      select: { id: true, code: true, title: true, status: true },
    });
    if (!current) throw new ToolError('实体不存在或不属于当前工作区');
    if (current.status === status) {
      return { id, code: current.code, status, unchanged: true };
    }

    await delegate.update({ where: { id }, data: { status } });
    await publishStatusChanged(
      this.events,
      ctx.workspaceId,
      type,
      { id: current.id, code: current.code, title: current.title },
      current.status,
      status,
    );
    await this.writeAudit(ctx, 'update_status', type, id, {
      code: current.code,
      from: current.status,
      to: status,
    });

    return { id, code: current.code, from: current.status, to: status };
  }

  private async assertWritable(ctx: McpContext): Promise<void> {
    const role = await this.resolveRole(ctx);
    if (role === 'VIEWER') {
      throw new ToolError('当前 token 所属账号在该工作区只有 VIEWER 权限，不能写入');
    }
  }

  /** 指定 featureId 时校验归属；否则复用/创建「MCP 导入」功能 */
  private async ensureFeature(
    ctx: McpContext,
    preferredId?: unknown,
  ): Promise<{ id: string; code: string | null }> {
    if (typeof preferredId === 'string' && preferredId.trim()) {
      const f = await this.prisma.feature.findFirst({
        where: { id: preferredId.trim(), workspaceId: ctx.workspaceId, deletedAt: null },
        select: { id: true, code: true },
      });
      if (!f) throw new ToolError('featureId 不存在或不属于当前工作区');
      return f;
    }

    const existing = await this.prisma.feature.findFirst({
      where: { workspaceId: ctx.workspaceId, title: 'MCP 导入', deletedAt: null },
      select: { id: true, code: true },
    });
    if (existing) return existing;

    return withCodeRetry(this.prisma, ctx.workspaceId, 'FEATURE', (code) =>
      this.prisma.feature.create({
        data: {
          workspaceId: ctx.workspaceId,
          title: 'MCP 导入',
          description: '通过 MCP 工具创建的任务自动归入此功能',
          code,
          createdById: ctx.actorId,
        },
        select: { id: true, code: true },
      }),
    );
  }

  /** 审计失败不阻断工具（工具已生效，报错会让调用方误判为失败），但必须留下错误日志 */
  private async writeAudit(
    ctx: McpContext,
    tool: string,
    targetType: string,
    targetId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.log({
        action: 'MCP_TOOL_CALL',
        category: 'DATA',
        actorId: ctx.actorId,
        targetType,
        targetId,
        result: 'SUCCESS',
        ip: ctx.ip,
        userAgent: ctx.userAgent,
        detail: { tool, ...detail },
      });
    } catch (e) {
      this.logger.error(`MCP audit write failed (${tool} ${targetType}:${targetId}): ${(e as Error)?.message}`);
    }
  }

  private clampInt(v: unknown, fallback: number, min: number, max: number): number {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }
}
