import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { AuditService } from '../audit/audit.service';
import { SearchService } from '../search/search.service';
import { AiConfigService } from './ai-config.service';
import { llmEnabled, callLlm, extractJson } from '../../common/llm';
import { withCodeRetry } from '../../common/code-generator';
import { getSecret } from '../../common/config/env-secrets';
import { publishEntityCreated, publishStatusChanged } from '../../common/entity-events';
import {
  FEATURE_STATUSES,
  IDEA_STATUSES,
  STORY_STATUSES,
  SUPPORT_STATUSES,
} from '../../common/constants/entity-statuses';

export interface BuildAction {
  op: 'create_story' | 'update_status';
  /** create_story */
  title?: string;
  description?: string;
  featureCode?: string;
  /** update_status */
  entityType?: 'IDEA' | 'FEATURE' | 'STORY' | 'SUPPORT';
  entityCode?: string;
  status?: string;
}

interface SignedPayload {
  workspaceId: string;
  userId: string;
  exp: number;
  jti: string;
  actions: BuildAction[];
}

const MAX_ACTIONS = 20;
const PREVIEW_TTL_MS = 5 * 60_000;

const STATUS_MAP: Record<string, readonly string[]> = {
  IDEA: IDEA_STATUSES,
  FEATURE: FEATURE_STATUSES,
  STORY: STORY_STATUSES,
  SUPPORT: SUPPORT_STATUSES,
};

const MODEL_MAP: Record<string, string> = {
  IDEA: 'idea',
  FEATURE: 'feature',
  STORY: 'story',
  SUPPORT: 'support',
};

/**
 * AI Build（2026-12-05，决策 3：预览 → 确认 → 执行）。
 *
 * 为什么必须两段：
 * - LLM 输出不可信，直接落库一次幻觉可能批量改坏数据
 * - 预览阶段做完整校验（操作白名单 / 状态枚举 / 条数上限）
 * - 确认凭据用 HMAC 签名并绑定 workspace + user + 5 分钟有效期 + 一次性 jti
 *
 * 执行阶段复用现有写路径（code-generator / 实体事件 / 审计链），不绕过任何校验。
 */
@Injectable()
export class AiBuildService {
  private readonly logger = new Logger(AiBuildService.name);
  /** 一次性凭据：jti -> exp（单实例；多实例需换 Redis） */
  private readonly usedJti = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly aiConfig: AiConfigService,
  ) {}

  // ===== 预览 =====

  async preview(
    workspaceId: string,
    instruction: string,
    user: { id: string; role?: string },
  ): Promise<{
    source: 'llm' | 'no-key' | 'empty' | 'invalid';
    actions: BuildAction[];
    warnings: string[];
    previewToken: string | null;
    expiresAt: string | null;
    message?: string;
  }> {
    const text = instruction?.trim();
    if (!text) throw new BadRequestException('instruction is required');

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (!llmEnabled(cfg)) {
      return {
        source: 'no-key',
        actions: [],
        warnings: [],
        previewToken: null,
        expiresAt: null,
        message: '当前工作区尚未配置 AI 服务，无法生成执行计划。',
      };
    }

    // 候选实体：让模型只引用真实存在的编号
    const recall = await this.search
      .globalSearch(workspaceId, text, { userId: user.id, role: user.role ?? 'VIEWER' })
      .catch(() => ({ results: [] as any[] }));
    const candidates = (recall.results ?? []).slice(0, 15);

    const candidateText = candidates.length
      ? candidates
          .map((e: any) => `- [${e.entityType}] ${e.code ?? ''} ${e.title}（${e.status}）`)
          .join('\n')
      : '（没有召回候选实体）';

    const statusText = Object.entries(STATUS_MAP)
      .map(([k, v]) => `${k}: ${v.join(' / ')}`)
      .join('\n');

    const res = await callLlm(
      [
        '你是 Pinecone 产品管理平台的执行计划生成器。把用户指令转换成结构化操作列表。',
        '可用操作：',
        '1) create_story: {"op":"create_story","title":"...","description":"..."}',
        '2) update_status: {"op":"update_status","entityType":"STORY","entityCode":"PIN-T-3","status":"DONE"}',
        '规则：',
        '- update_status 只能引用「候选实体」中出现的编号，不确定就不要生成',
        '- status 必须是该实体类型的合法值（见下方枚举）',
        `- 最多 ${MAX_ACTIONS} 条；只输出 JSON：{"actions":[...],"notes":"可选说明"}`,
        '合法状态枚举：',
        statusText,
      ].join('\n'),
      `用户指令：${text}\n\n候选实体：\n${candidateText}`,
      { json: true, maxTokens: 1200 },
      cfg,
    );

    if (!res.ok) {
      return {
        source: 'invalid',
        actions: [],
        warnings: [],
        previewToken: null,
        expiresAt: null,
        message: `AI 调用失败（${res.reason ?? 'unknown'}）`,
      };
    }

    const parsed = extractJson<{ actions?: unknown }>(res.text);
    const rawActions = Array.isArray(parsed?.actions) ? parsed!.actions : [];
    const { actions, warnings } = this.normalize(rawActions);

    if (actions.length === 0) {
      return {
        source: 'empty',
        actions: [],
        warnings,
        previewToken: null,
        expiresAt: null,
        message: '没有生成可执行的操作。可以换个更具体的说法（例如“把 PIN-T-3 改成 DONE”）。',
      };
    }

    const exp = Date.now() + PREVIEW_TTL_MS;
    const payload: SignedPayload = {
      workspaceId,
      userId: user.id,
      exp,
      jti: randomBytes(8).toString('hex'),
      actions,
    };

    return {
      source: 'llm',
      actions,
      warnings,
      previewToken: this.sign(payload),
      expiresAt: new Date(exp).toISOString(),
    };
  }

  // ===== 执行 =====

  async execute(
    workspaceId: string,
    previewToken: string,
    user: { id: string },
  ): Promise<{
    summary: { total: number; succeeded: number; failed: number };
    results: Array<{ index: number; ok: boolean; message: string; code?: string | null; entityId?: string }>;
  }> {
    const payload = this.verify(previewToken);
    if (payload.workspaceId !== workspaceId) {
      throw new BadRequestException('预览凭据与当前工作区不匹配');
    }
    if (payload.userId !== user.id) {
      throw new BadRequestException('预览凭据与当前用户不匹配');
    }
    this.consumeJti(payload.jti, payload.exp);

    const results: Array<{
      index: number;
      ok: boolean;
      message: string;
      code?: string | null;
      entityId?: string;
    }> = [];

    for (let i = 0; i < payload.actions.length; i++) {
      const action = payload.actions[i];
      try {
        if (action.op === 'create_story') {
          const created = await this.execCreateStory(workspaceId, user.id, action);
          results.push({ index: i, ok: true, message: `已创建 ${created.code ?? ''}`, code: created.code, entityId: created.id });
        } else if (action.op === 'update_status') {
          const updated = await this.execUpdateStatus(workspaceId, action);
          results.push({
            index: i,
            ok: true,
            message: `${action.entityCode} ${updated.from} → ${updated.to}`,
            code: action.entityCode,
            entityId: updated.id,
          });
        } else {
          results.push({ index: i, ok: false, message: `不支持的操作：${String((action as any).op)}` });
        }
      } catch (e) {
        results.push({ index: i, ok: false, message: (e as Error)?.message ?? '执行失败' });
      }
    }

    const succeeded = results.filter((r) => r.ok).length;
    const summary = { total: results.length, succeeded, failed: results.length - succeeded };

    await this.auditSafe({
      action: 'AI_BUILD_EXECUTE',
      actorId: user.id,
      targetType: 'WORKSPACE',
      targetId: workspaceId,
      detail: { summary, actions: payload.actions },
    });

    return { summary, results };
  }

  // ===== 执行细节 =====

  private async execCreateStory(
    workspaceId: string,
    actorId: string,
    action: BuildAction,
  ): Promise<{ id: string; code: string | null }> {
    const title = String(action.title ?? '').trim().slice(0, 200);
    if (!title) throw new Error('任务标题为空');
    const description = action.description ? String(action.description).slice(0, 8000) : null;

    const feature = await this.ensureFeature(workspaceId, actorId, action.featureCode);

    const story = await withCodeRetry(this.prisma, workspaceId, 'STORY', (code) =>
      this.prisma.story.create({
        data: {
          workspaceId,
          featureId: feature.id,
          title,
          description,
          code,
          status: 'OPEN',
          priority: 'P3',
          createdById: actorId,
        },
        select: { id: true, code: true, title: true },
      }),
    );

    await publishEntityCreated(this.events, workspaceId, 'STORY', {
      id: story.id,
      code: story.code,
      title: story.title,
    });
    return { id: story.id, code: story.code };
  }

  private async execUpdateStatus(
    workspaceId: string,
    action: BuildAction,
  ): Promise<{ id: string; from: string; to: string }> {
    const type = String(action.entityType ?? '').toUpperCase();
    const code = String(action.entityCode ?? '').trim();
    const to = String(action.status ?? '').trim().toUpperCase();

    const statuses = STATUS_MAP[type];
    const model = MODEL_MAP[type];
    if (!statuses || !model) throw new Error(`不支持的实体类型：${type}`);
    if (!code) throw new Error('实体编号为空');
    if (!statuses.includes(to)) {
      throw new Error(`非法的 ${type} 状态「${to}」（允许：${statuses.join(' / ')}）`);
    }

    const delegate = (this.prisma as any)[model];
    const current = await delegate.findFirst({
      where: { code, workspaceId, deletedAt: null },
      select: { id: true, code: true, title: true, status: true },
    });
    if (!current) throw new Error(`未找到实体 ${code}`);
    if (current.status === to) return { id: current.id, from: current.status, to };

    await delegate.update({ where: { id: current.id }, data: { status: to } });
    await publishStatusChanged(
      this.events,
      workspaceId,
      type,
      { id: current.id, code: current.code, title: current.title },
      current.status,
      to,
    );
    return { id: current.id, from: current.status, to };
  }

  private async ensureFeature(
    workspaceId: string,
    actorId: string,
    featureCode?: string,
  ): Promise<{ id: string; code: string | null }> {
    if (featureCode?.trim()) {
      const f = await this.prisma.feature.findFirst({
        where: { workspaceId, code: featureCode.trim(), deletedAt: null },
        select: { id: true, code: true },
      });
      if (f) return f;
      // 模型引用了不存在的编号 → 回退到默认功能，避免整条失败
    }

    const existing = await this.prisma.feature.findFirst({
      where: { workspaceId, title: 'AI 生成', deletedAt: null },
      select: { id: true, code: true },
    });
    if (existing) return existing;

    return withCodeRetry(this.prisma, workspaceId, 'FEATURE', (code) =>
      this.prisma.feature.create({
        data: {
          workspaceId,
          title: 'AI 生成',
          description: '通过 AI Build 创建的任务自动归入此功能',
          code,
          createdById: actorId,
        },
        select: { id: true, code: true },
      }),
    );
  }

  // ===== 校验与签名 =====

  /** 规范化 LLM 输出：丢弃非法项并记录原因，绝不把脏数据带进预览 */
  private normalize(raw: unknown[]): { actions: BuildAction[]; warnings: string[] } {
    const actions: BuildAction[] = [];
    const warnings: string[] = [];

    for (const item of raw.slice(0, MAX_ACTIONS * 2)) {
      if (actions.length >= MAX_ACTIONS) {
        warnings.push(`超过 ${MAX_ACTIONS} 条上限，其余已忽略`);
        break;
      }
      if (!item || typeof item !== 'object') continue;
      const a = item as Record<string, unknown>;
      const op = String(a.op ?? '');

      if (op === 'create_story') {
        const title = String(a.title ?? '').trim();
        if (!title) {
          warnings.push('有一条 create_story 缺少标题，已跳过');
          continue;
        }
        actions.push({
          op: 'create_story',
          title: title.slice(0, 200),
          description: typeof a.description === 'string' ? a.description.slice(0, 4000) : undefined,
          featureCode: typeof a.featureCode === 'string' ? a.featureCode.trim() : undefined,
        });
        continue;
      }

      if (op === 'update_status') {
        const entityType = String(a.entityType ?? '').toUpperCase();
        const entityCode = String(a.entityCode ?? '').trim();
        const status = String(a.status ?? '').trim().toUpperCase();
        const statuses = STATUS_MAP[entityType];
        if (!statuses) {
          warnings.push(`不支持的实体类型「${entityType}」，已跳过`);
          continue;
        }
        if (!entityCode) {
          warnings.push('有一条 update_status 缺少实体编号，已跳过');
          continue;
        }
        if (!statuses.includes(status)) {
          warnings.push(`${entityType} 状态「${status}」非法，已跳过`);
          continue;
        }
        actions.push({ op: 'update_status', entityType: entityType as BuildAction['entityType'], entityCode, status });
        continue;
      }

      warnings.push(`未知操作「${op}」，已跳过`);
    }

    return { actions, warnings };
  }

  private secret(): string {
    return getSecret('JWT_ACCESS_SECRET', 16);
  }

  private sign(payload: SignedPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', this.secret()).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  private verify(token: string): SignedPayload {
    const [body, sig] = String(token ?? '').split('.');
    if (!body || !sig) throw new BadRequestException('无效的预览凭据');
    const expected = createHmac('sha256', this.secret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new BadRequestException('预览凭据签名不正确');
    }
    let payload: SignedPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      throw new BadRequestException('预览凭据格式错误');
    }
    if (!payload?.exp || payload.exp < Date.now()) {
      throw new BadRequestException('预览已过期，请重新生成');
    }
    if (!Array.isArray(payload.actions)) throw new BadRequestException('预览凭据内容损坏');
    return payload;
  }

  /** 一次性凭据：同一 jti 只能执行一次（防重复点击造成重复创建） */
  private consumeJti(jti: string, exp: number): void {
    const now = Date.now();
    for (const [k, v] of this.usedJti) if (v < now) this.usedJti.delete(k);
    if (this.usedJti.has(jti)) {
      throw new BadRequestException('该预览已执行过，请重新生成');
    }
    this.usedJti.set(jti, exp);
  }

  private async auditSafe(entry: {
    action: string;
    actorId: string;
    targetType: string;
    targetId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.audit.log({
        action: entry.action,
        category: 'DATA',
        actorId: entry.actorId,
        targetType: entry.targetType,
        targetId: entry.targetId,
        result: 'SUCCESS',
        detail: entry.detail,
      });
    } catch (e) {
      this.logger.error(`AI build audit failed: ${(e as Error)?.message}`);
    }
  }
}
