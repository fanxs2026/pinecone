import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { EventsService } from '../../events/events.service';
import { AuditService } from '../../audit/audit.service';
import { publishStatusChanged } from '../../../common/entity-events';
import { encryptSecret, decryptSecret } from '../../../common/utils/secret-cipher';
import { assertSafeOutboundUrl } from '../../../common/utils/ssrf-guard';
import {
  detectVcsProvider,
  parseVcsEvent,
  verifyVcsSignature,
  type VcsProvider,
} from '../../../common/vcs-parser';

/**
 * 代码仓库集成（2026-12-05 从 EE overlay 下沉社区版，决策项 1）。
 *
 * 能力：
 * - 配置管理：一个工作区可绑多个 repo（provider + repoFullName 唯一）
 * - 入站：push / PR webhook → 解析实体编号（{SLUG}-{I|F|T|S}-{n}）→ 写 GithubLink
 * - 状态回写：PR merged → 实体置 DONE（可被 statusMap 覆盖）
 * - 出站：实体状态变更 → 按 link 找到 PR → 调 provider API 发评论
 *
 * 安全：
 * - webhookSecret / accessToken 均 AES-256-GCM 加密落库，明文只在创建时返回一次
 * - 验签用原始 body；GitHub HMAC-SHA256，GitLab/Gitee 明文 token 常量时间比较
 * - 出站 baseUrl 过 SSRF 校验（自建 GitLab / GitHub Enterprise 需显式放行私网）
 */
@Injectable()
export class VcsService {
  private readonly logger = new Logger(VcsService.name);

  /** 官方 API 根（用户可配 baseUrl 覆盖，例如 GitHub Enterprise / 自建 GitLab） */
  private static readonly DEFAULT_BASE_URL: Record<VcsProvider, string> = {
    GITHUB: 'https://api.github.com',
    GITLAB: 'https://gitlab.com',
    GITEE: 'https://gitee.com',
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventsService: EventsService,
    private readonly audit: AuditService,
  ) {}

  // ===== 配置管理 =====

  async list(workspaceId: string) {
    const rows = await this.prisma.githubConfig.findMany({
      where: { workspaceId },
      select: {
        id: true,
        provider: true,
        repoFullName: true,
        enabled: true,
        statusMap: true,
        accessTokenEnc: true,
        createdAt: true,
        _count: { select: { links: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row: any) => {
      const { accessTokenEnc, ...rest } = row;
      return { ...rest, hasAccessToken: Boolean(accessTokenEnc) };
    });
  }

  async create(
    workspaceId: string,
    input: {
      repoFullName: string;
      provider?: VcsProvider;
      accessToken?: string;
      statusMap?: Record<string, string>;
    },
  ) {
    const provider: VcsProvider = input.provider ?? 'GITHUB';
    const name = input.repoFullName
      .trim()
      .replace(/^https?:\/\/[^/]+\//, '')
      .replace(/\.git$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(name)) {
      throw new BadRequestException('Invalid repo name, expected "owner/repo"');
    }
    const existing = await this.prisma.githubConfig.findFirst({
      where: { workspaceId, repoFullName: name },
    });
    if (existing) throw new BadRequestException('Repo already configured');

    const webhookSecret = randomBytes(16).toString('hex');
    const config = await this.prisma.githubConfig.create({
      data: {
        workspaceId,
        provider,
        repoFullName: name,
        webhookSecret: encryptSecret(webhookSecret),
        accessTokenEnc: input.accessToken?.trim() ? encryptSecret(input.accessToken.trim()) : null,
        statusMap: (input.statusMap as any) ?? undefined,
      },
    });
    return {
      id: config.id,
      provider: config.provider,
      repoFullName: config.repoFullName,
      webhookSecret,
      webhookUrl: `/api/workspaces/${workspaceId}/vcs/webhook`,
    };
  }

  async update(
    workspaceId: string,
    id: string,
    input: {
      enabled?: boolean;
      accessToken?: string;
      clearAccessToken?: boolean;
      statusMap?: Record<string, string>;
    },
  ) {
    const row = await this.prisma.githubConfig.findFirst({ where: { id, workspaceId } });
    if (!row) throw new NotFoundException('VCS config not found');

    let accessTokenEnc = row.accessTokenEnc;
    if (input.clearAccessToken) accessTokenEnc = null;
    else if (input.accessToken?.trim()) accessTokenEnc = encryptSecret(input.accessToken.trim());

    const updated = await this.prisma.githubConfig.update({
      where: { id: row.id },
      data: {
        enabled: input.enabled ?? row.enabled,
        accessTokenEnc,
        statusMap: input.statusMap !== undefined ? ((input.statusMap as any) ?? null) : row.statusMap,
      },
    });
    return {
      id: updated.id,
      provider: updated.provider,
      repoFullName: updated.repoFullName,
      enabled: updated.enabled,
      hasAccessToken: Boolean(updated.accessTokenEnc),
      statusMap: updated.statusMap,
    };
  }

  async remove(workspaceId: string, id: string) {
    await this.prisma.githubConfig.deleteMany({ where: { id, workspaceId } });
    return { ok: true };
  }

  // ===== 入站 Webhook =====

  private verifyGithubSignature(
    secret: string,
    rawBody: string,
    signature: string | undefined,
  ): boolean {
    if (!signature) return false;
    const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
    try {
      return timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    } catch {
      return false;
    }
  }

  /** 从文本中解析实体编号（如 CEDA-T-5 / CEDA-F-12） */
  parseEntityCodes(text: string, workspaceSlug: string): Array<{ entityType: string; code: string }> {
    const prefixMap: Record<string, string> = { I: 'IDEA', F: 'FEATURE', T: 'STORY', S: 'SUPPORT' };
    const re = new RegExp(`\\b${workspaceSlug}-([IFTS])-(\\d+)\\b`, 'gi');
    const found: Array<{ entityType: string; code: string }> = [];
    const seen = new Set<string>();
    for (const m of text.matchAll(re)) {
      const code = `${workspaceSlug}-${m[1]}-${m[2]}`;
      const key = code.toUpperCase();
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ entityType: prefixMap[m[1].toUpperCase()], code });
      }
    }
    return found;
  }

  private async findEntity(workspaceId: string, entityType: string, code: string) {
    const table = {
      STORY: this.prisma.story,
      IDEA: this.prisma.idea,
      FEATURE: this.prisma.feature,
      SUPPORT: this.prisma.support,
    }[entityType as 'STORY'];
    if (!table) return null;
    const r = await (table as any).findFirst({ where: { workspaceId, code } });
    return r ? { id: r.id as string } : null;
  }

  /** 处理 VCS Webhook：push / pull_request（多平台） */
  async handleWebhook(
    workspaceId: string,
    rawBody: string,
    headers: Record<string, string | undefined>,
  ) {
    const provider = detectVcsProvider(headers);
    if (!provider) return { received: true, matched: 0, event: '' };

    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Invalid JSON body');
    }

    const event = parseVcsEvent(provider, body);
    if (!event) return { received: true, matched: 0, event: provider };

    const config = await this.prisma.githubConfig.findFirst({
      // provider 必须参与匹配：同工作区可能存在同名仓库的 GitHub 与 GitLab 配置，
      // 只按 repoFullName 会命中错误配置（secret 不同 → 正常请求被误判签名失败）
      where: { workspaceId, provider, repoFullName: event.repoFullName },
    });
    if (!config || !config.enabled) return { received: true, matched: 0, event: provider };

    let secret = '';
    try {
      secret = decryptSecret(config.webhookSecret);
    } catch {
      secret = config.webhookSecret; // 存量明文兼容
    }
    if (
      !verifyVcsSignature(provider, secret, rawBody, headers, (s, b, sig) =>
        this.verifyGithubSignature(s, b, sig),
      )
    ) {
      throw new BadRequestException('Invalid webhook signature');
    }

    let matched = 0;
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId } });
    const slug = (workspace?.slug || '').toUpperCase();

    if (event.kind === 'push') {
      const branch = event.branch || '';
      for (const c of event.commits ?? []) {
        const codes = this.parseEntityCodes(`${c.message || ''} ${branch}`, slug);
        for (const { entityType, code } of codes) {
          const entity = await this.findEntity(workspaceId, entityType, code);
          if (!entity) continue;
          const existing = await this.prisma.githubLink.findFirst({
            where: { workspaceId, configId: config.id, githubType: 'COMMIT', commitSha: c.id || '' },
          });
          const data = {
            workspaceId,
            configId: config.id,
            entityType,
            entityId: entity.id,
            githubType: 'COMMIT',
            commitSha: c.id || '',
            title: (c.message || '').split('\n')[0].slice(0, 200),
            url: c.url || null,
            author: c.author || null,
            state: 'PUSHED',
          };
          if (existing) {
            await this.prisma.githubLink.update({ where: { id: existing.id }, data: { title: data.title } });
          } else {
            await this.prisma.githubLink.create({ data });
          }
          matched++;
        }
      }
    } else if (event.kind === 'pr' && event.pr) {
      const pr = event.pr;
      const text = `${pr.title || ''} ${pr.body || ''}`;
      const codes = this.parseEntityCodes(text, slug);
      const state = pr.merged ? 'MERGED' : pr.state === 'closed' ? 'CLOSED' : 'OPEN';
      for (const { entityType, code } of codes) {
        const entity = await this.findEntity(workspaceId, entityType, code);
        if (!entity) continue;
        const existing = await this.prisma.githubLink.findFirst({
          where: { workspaceId, configId: config.id, githubType: 'PR', prNumber: pr.number ?? 0 },
        });
        const data = {
          workspaceId,
          configId: config.id,
          entityType,
          entityId: entity.id,
          githubType: 'PR',
          prNumber: pr.number ?? 0,
          title: pr.title?.slice(0, 200) || null,
          url: pr.url || null,
          author: pr.author || null,
          state,
        };
        if (existing) {
          await this.prisma.githubLink.update({
            where: { id: existing.id },
            data: { state, title: data.title },
          });
        } else {
          await this.prisma.githubLink.create({ data });
        }

        if (pr.merged) {
          await this.autoCompleteOnMerge(workspaceId, entityType, entity, config.statusMap, {
            provider,
            repoFullName: event.repoFullName,
            prNumber: pr.number ?? 0,
          });
        }
        matched++;
      }
    }

    return { received: true, matched, event: provider };
  }

  /** PR merged → 实体状态回写（statusMap 覆盖，默认 DONE；仅非终态才改） */
  private async autoCompleteOnMerge(
    workspaceId: string,
    entityType: string,
    entity: { id: string },
    statusMap: unknown,
    source: { provider: string; repoFullName: string; prNumber: number },
  ) {
    const map = (statusMap as Record<string, string> | null) ?? {};
    const target = map.prMerged || 'DONE';
    const terminal = ['DONE', 'CANCELED', 'CANCELLED', 'CLOSED'];

    if (entityType === 'STORY') {
      const s = await this.prisma.story.findUnique({
        where: { id: entity.id },
        select: { status: true, code: true, title: true },
      });
      if (s && !terminal.includes(s.status)) {
        const updated = await this.prisma.story.update({
          where: { id: entity.id },
          data: { status: target },
        });
        await publishStatusChanged(
          this.eventsService,
          workspaceId,
          'STORY',
          { id: updated.id, code: updated.code, title: updated.title },
          s.status,
          target,
        );
        await this.auditMerge(workspaceId, 'STORY', entity.id, updated.code, s.status, target, source);
      }
    } else if (entityType === 'FEATURE') {
      const f = await this.prisma.feature.findUnique({
        where: { id: entity.id },
        select: { status: true, code: true, title: true },
      });
      if (f && !terminal.includes(f.status)) {
        const updated = await this.prisma.feature.update({
          where: { id: entity.id },
          data: { status: target },
        });
        await publishStatusChanged(
          this.eventsService,
          workspaceId,
          'FEATURE',
          { id: updated.id, code: updated.code, title: updated.title },
          f.status,
          target,
        );
        await this.auditMerge(workspaceId, 'FEATURE', entity.id, updated.code, f.status, target, source);
      }
    }
  }

  /** 外部 webhook 改状态必须留痕（等保 8.1.4.3）：actor 为空，来源写进 detail */
  private async auditMerge(
    workspaceId: string,
    entityType: string,
    entityId: string,
    code: string | null,
    from: string,
    to: string,
    source: { provider: string; repoFullName: string; prNumber: number },
  ): Promise<void> {
    try {
      await this.audit.log({
        action: 'VCS_PR_MERGED',
        category: 'DATA',
        targetType: entityType,
        targetId: entityId,
        result: 'SUCCESS',
        detail: { code, from, to, ...source, workspaceId },
      });
    } catch (e) {
      this.logger.warn(`vcs merge audit failed: ${(e as Error)?.message}`);
    }
  }

  // ===== 出站回写 =====

  /**
   * 实体状态变更 → 在关联 PR 下发评论。
   *
   * 只处理 STATUS_CHANGED 且存在 PR link 的场景；没有 token / 没有 link 直接跳过。
   * 投递语义 at-least-once：重试可能重复评论（评论不致命，可人工删）。
   */
  async pushStatusComment(event: {
    workspaceId: string | null;
    entityType: string;
    entityId: string | null;
    action: string;
    payload: unknown;
  }): Promise<void> {
    if (!event.workspaceId || !event.entityId) return;
    if (event.action !== 'STATUS_CHANGED') return;

    const payload = (event.payload ?? {}) as { code?: string; title?: string; from?: string; to?: string };
    if (!payload.to || payload.to === payload.from) return;

    const links = await this.prisma.githubLink.findMany({
      where: {
        workspaceId: event.workspaceId,
        entityType: event.entityType,
        entityId: event.entityId,
        githubType: 'PR',
        prNumber: { not: null },
      },
      include: { config: true },
      take: 5,
    });
    if (links.length === 0) return;

    const body = [
      `**Pinecone 状态更新**：${payload.code ?? event.entityId}`,
      payload.title ? `> ${payload.title}` : '',
      `${payload.from ?? '?'} → **${payload.to}**`,
    ]
      .filter(Boolean)
      .join('\n');

    for (const link of links) {
      const cfg = link.config;
      if (!cfg.enabled || !cfg.accessTokenEnc) continue;
      let token: string;
      try {
        token = decryptSecret(cfg.accessTokenEnc);
      } catch (e) {
        this.logger.warn(`decrypt vcs token failed (config=${cfg.id}): ${(e as Error)?.message}`);
        continue;
      }
      try {
        await this.postComment(cfg.provider as VcsProvider, cfg.repoFullName, link.prNumber!, body, token);
      } catch (e) {
        // 交给统一分发器退避：抛出去让整条事件 markFailed
        throw new Error(`vcs comment failed (${cfg.provider} ${cfg.repoFullName}#${link.prNumber}): ${(e as Error)?.message}`);
      }
    }
  }

  private async postComment(
    provider: VcsProvider,
    repoFullName: string,
    prNumber: number,
    body: string,
    token: string,
    baseUrlOverride?: string | null,
  ): Promise<void> {
    const base = (baseUrlOverride || VcsService.DEFAULT_BASE_URL[provider]).replace(/\/+$/, '');
    await assertSafeOutboundUrl(base);
    const url =
      provider === 'GITHUB'
        ? `${base}/repos/${repoFullName}/issues/${prNumber}/comments`
        : provider === 'GITLAB'
          ? `${base}/api/v4/projects/${encodeURIComponent(repoFullName)}/merge_requests/${prNumber}/notes`
          : `${base}/api/v5/repos/${repoFullName}/issues/${prNumber}/comments`;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider === 'GITHUB') {
      headers.Authorization = `Bearer ${token}`;
      headers.Accept = 'application/vnd.github+json';
    } else if (provider === 'GITLAB') {
      headers['PRIVATE-TOKEN'] = token;
    }

    const res = await fetch(
      provider === 'GITEE' ? `${url}?access_token=${encodeURIComponent(token)}` : url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ body }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${text.slice(0, 200)}`);
    }
  }

  // ===== 关联查询 =====

  async listLinksForEntity(workspaceId: string, entityType: string, entityId: string) {
    return this.prisma.githubLink.findMany({
      where: { workspaceId, entityType, entityId },
      select: {
        id: true,
        githubType: true,
        prNumber: true,
        commitSha: true,
        title: true,
        state: true,
        url: true,
        author: true,
        createdAt: true,
        config: { select: { repoFullName: true, provider: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}
