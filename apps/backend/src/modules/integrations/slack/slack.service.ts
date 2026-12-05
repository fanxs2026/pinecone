import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { encryptSecret, decryptSecret } from '../../../common/utils/secret-cipher';
import { withCodeRetry } from '../../../common/code-generator';

/** Slack 入站事件/命令的请求头 */
interface SlackHeaders {
  'x-slack-request-timestamp'?: string;
  'x-slack-signature'?: string;
  [k: string]: string | undefined;
}

export interface SlackConfigView {
  configured: boolean;
  enabled: boolean;
  teamId: string | null;
  teamName: string | null;
  defaultChannelId: string | null;
  hasBotToken: boolean;
  hasSigningSecret: boolean;
}

export interface SlackCommandResult {
  response_type: 'ephemeral';
  text: string;
}

/**
 * Slack 双向集成（2026-12-05）。
 *
 * 入站：Events API（app_mention）+ Slash Command（/pinecone）。
 * 出站：实体 CREATED / STATUS_CHANGED → chat.postMessage。
 *
 * 安全：
 * - 验签 = HMAC-SHA256(signingSecret, `v0:${timestamp}:${rawBody}`)，5 分钟时间窗防重放
 * - botToken / signingSecret AES-256-GCM 加密；signingSecret 可空 → env SLACK_SIGNING_SECRET
 * - 入站按 team_id 反查工作区（teamId 全局唯一，避免跨工作区串数据）
 */
@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ===== 配置管理 =====

  async getView(workspaceId: string): Promise<SlackConfigView> {
    const row = await this.prisma.slackConnection.findUnique({ where: { workspaceId } });
    return {
      configured: Boolean(row),
      enabled: row?.enabled ?? false,
      teamId: row?.teamId ?? null,
      teamName: row?.teamName ?? null,
      defaultChannelId: row?.defaultChannelId ?? null,
      hasBotToken: Boolean(row?.botTokenEnc),
      hasSigningSecret: Boolean(row?.signingSecretEnc),
    };
  }

  async save(
    workspaceId: string,
    dto: {
      teamId: string;
      teamName?: string;
      botToken?: string;
      signingSecret?: string;
      clearSigningSecret?: boolean;
      defaultChannelId?: string;
      enabled?: boolean;
    },
    userId: string,
  ): Promise<SlackConfigView> {
    const existing = await this.prisma.slackConnection.findUnique({ where: { workspaceId } });

    let botTokenEnc = existing?.botTokenEnc ?? null;
    if (dto.botToken?.trim()) botTokenEnc = encryptSecret(dto.botToken.trim());
    if (!botTokenEnc) throw new BadRequestException('botToken is required');

    let signingSecretEnc = existing?.signingSecretEnc ?? null;
    if (dto.clearSigningSecret) signingSecretEnc = null;
    else if (dto.signingSecret?.trim()) signingSecretEnc = encryptSecret(dto.signingSecret.trim());

    // teamId 全局唯一：同一 Slack 团队不能绑到两个工作区（入站无法消歧）
    const conflict = await this.prisma.slackConnection.findFirst({
      where: { teamId: dto.teamId, workspaceId: { not: workspaceId } },
    });
    if (conflict) {
      throw new BadRequestException('该 Slack 团队已绑定其他工作区，请先解除原绑定');
    }

    const data = {
      teamId: dto.teamId,
      teamName: dto.teamName ?? existing?.teamName ?? null,
      botTokenEnc,
      signingSecretEnc,
      defaultChannelId:
        dto.defaultChannelId !== undefined
          ? dto.defaultChannelId || null
          : (existing?.defaultChannelId ?? null),
      enabled: dto.enabled ?? existing?.enabled ?? true,
    };

    if (existing) {
      await this.prisma.slackConnection.update({ where: { id: existing.id }, data });
    } else {
      await this.prisma.slackConnection.create({
        data: { ...data, workspaceId, createdById: userId },
      });
    }
    return this.getView(workspaceId);
  }

  async remove(workspaceId: string) {
    await this.prisma.slackConnection.deleteMany({ where: { workspaceId } });
    return { ok: true };
  }

  // ===== 验签 =====

  async resolveSigningSecret(conn: { signingSecretEnc: string | null } | null): Promise<string | null> {
    if (conn?.signingSecretEnc) {
      try {
        return decryptSecret(conn.signingSecretEnc);
      } catch (e) {
        this.logger.warn(`decrypt slack signing secret failed: ${(e as Error)?.message}`);
      }
    }
    return process.env.SLACK_SIGNING_SECRET?.trim() || null;
  }

  verifySignature(
    rawBody: string,
    timestamp: string | undefined,
    signature: string | undefined,
    secret: string,
  ): boolean {
    if (!timestamp || !signature) return false;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    // 5 分钟时间窗：防重放（Slack 官方建议）
    if (Math.abs(Date.now() / 1000 - ts) > 300) return false;
    const expected =
      'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${rawBody}`).digest('hex');
    try {
      const a = Buffer.from(expected);
      const b = Buffer.from(signature);
      return a.length === b.length && timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  private async findConnByTeam(teamId: string | undefined) {
    if (!teamId) return null;
    return this.prisma.slackConnection.findFirst({ where: { teamId, enabled: true } });
  }

  // ===== 入站：Events API =====

  async handleEvent(rawBody: string, headers: SlackHeaders) {
    let body: any;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Invalid JSON body');
    }

    const conn = await this.findConnByTeam(body?.team_id);
    const secret = await this.resolveSigningSecret(conn);
    if (!secret) throw new BadRequestException('Slack signing secret not configured');
    if (
      !this.verifySignature(
        rawBody,
        headers['x-slack-request-timestamp'],
        headers['x-slack-signature'],
        secret,
      )
    ) {
      throw new BadRequestException('Invalid Slack signature');
    }

    // URL 验证：Slack 配置 Events URL 时的一次性 challenge
    if (body?.type === 'url_verification') {
      return { challenge: body.challenge };
    }

    if (body?.type !== 'event_callback' || !conn) return { ok: true };

    const ev = body.event;
    // 忽略机器人自己的消息，防止回复循环
    if (!ev || ev.bot_id || ev.subtype === 'bot_message') return { ok: true };

    if (ev.type === 'app_mention') {
      const text = String(ev.text || '')
        .replace(/<@[^>]+>/g, '')
        .trim();
      const reply = await this.runCommand(conn, text);
      if (reply) await this.postMessage(conn, reply, ev.channel);
    }
    return { ok: true };
  }

  // ===== 入站：Slash Command =====

  async handleCommand(rawBody: string, headers: SlackHeaders): Promise<SlackCommandResult> {
    let body: any;
    try {
      body = new URLSearchParams(rawBody);
    } catch {
      throw new BadRequestException('Invalid form body');
    }
    const teamId = body.get('team_id') || undefined;
    const conn = await this.findConnByTeam(teamId);
    const secret = await this.resolveSigningSecret(conn);
    if (!secret) throw new BadRequestException('Slack signing secret not configured');
    if (
      !this.verifySignature(
        rawBody,
        headers['x-slack-request-timestamp'],
        headers['x-slack-signature'],
        secret,
      )
    ) {
      throw new BadRequestException('Invalid Slack signature');
    }
    if (!conn) {
      return { response_type: 'ephemeral', text: '当前 Slack 团队尚未绑定 Pinecone 工作区。' };
    }

    const text = (body.get('text') || '').trim();
    const reply = await this.runCommand(conn, text);
    return { response_type: 'ephemeral', text: reply || this.helpText() };
  }

  // ===== 命令执行 =====

  private helpText(): string {
    return [
      'Pinecone 命令：',
      '• `/pinecone create <标题>` — 创建任务（挂在「Slack 导入」功能下）',
      '• `/pinecone help` — 显示本帮助',
    ].join('\n');
  }

  private async runCommand(
    conn: { workspaceId: string; createdById: string },
    text: string,
  ): Promise<string> {
    const input = text.trim();
    if (!input || input === 'help') return this.helpText();

    const createMatch = input.match(/^create\s+(.+)$/i);
    if (createMatch) {
      const title = createMatch[1].trim().slice(0, 200);
      if (!title) return '请提供任务标题：`/pinecone create <标题>`';
      try {
        const story = await this.createStory(conn, title);
        return `已创建任务 ${story.code ?? ''}：${story.title}`;
      } catch (e) {
        this.logger.warn(`slack create story failed: ${(e as Error)?.message}`);
        return `创建失败：${(e as Error)?.message ?? 'unknown'}`;
      }
    }

    return `无法识别的命令。\n${this.helpText()}`;
  }

  /** 创建任务：自动挂到工作区的「Slack 导入」功能下（不存在则创建） */
  private async createStory(
    conn: { workspaceId: string; createdById: string },
    title: string,
  ): Promise<{ id: string; code: string | null; title: string }> {
    const existingFeature = await this.prisma.feature.findFirst({
      where: { workspaceId: conn.workspaceId, title: 'Slack 导入', deletedAt: null },
      select: { id: true },
    });
    const feature =
      existingFeature ??
      (await withCodeRetry(this.prisma, conn.workspaceId, 'FEATURE', (code) =>
        this.prisma.feature.create({
          data: {
            workspaceId: conn.workspaceId,
            title: 'Slack 导入',
            description: '通过 Slack 命令创建的任务自动归入此功能',
            code,
            createdById: conn.createdById,
          },
          select: { id: true },
        }),
      ));

    return withCodeRetry(this.prisma, conn.workspaceId, 'STORY', (code) =>
      this.prisma.story.create({
        data: {
          workspaceId: conn.workspaceId,
          featureId: feature.id,
          title,
          code,
          status: 'OPEN',
          priority: 'P3',
          createdById: conn.createdById,
        },
        select: { id: true, code: true, title: true },
      }),
    ).then(async (story) => {
      // 外部命令创建任务必须留痕（等保 8.1.4.3）
      try {
        await this.audit.log({
          action: 'SLACK_COMMAND_CREATE_STORY',
          category: 'DATA',
          actorId: conn.createdById,
          targetType: 'STORY',
          targetId: story.id,
          result: 'SUCCESS',
          detail: { code: story.code, title: story.title, featureId: feature!.id, source: 'slack' },
        });
      } catch (e) {
        this.logger.warn(`slack create audit failed: ${(e as Error)?.message}`);
      }
      return story;
    });
  }

  // ===== 出站 =====

  async notifyEntityEvent(event: {
    workspaceId: string | null;
    entityType: string;
    entityId: string | null;
    action: string;
    payload: unknown;
  }): Promise<void> {
    if (!event.workspaceId) return;
    if (event.action !== 'CREATED' && event.action !== 'STATUS_CHANGED') return;

    const conn = await this.prisma.slackConnection.findUnique({
      where: { workspaceId: event.workspaceId },
    });
    if (!conn || !conn.enabled || !conn.defaultChannelId) return;

    const p = (event.payload ?? {}) as { code?: string; title?: string; from?: string; to?: string };
    const label = p.code || p.title || event.entityId || '';
    const text =
      event.action === 'CREATED'
        ? `[新建] ${label} ${p.title ?? ''}`.trim()
        : `[状态] ${label} ${p.from ?? '?'} → ${p.to ?? '?'}`.trim();

    await this.postMessage(conn, text);
  }

  private async postMessage(
    conn: { botTokenEnc: string; defaultChannelId: string | null },
    text: string,
    channel?: string,
  ): Promise<void> {
    const target = channel || conn.defaultChannelId;
    if (!target) return;

    let token: string;
    try {
      token = decryptSecret(conn.botTokenEnc);
    } catch (e) {
      throw new Error(`decrypt slack token failed: ${(e as Error)?.message}`);
    }

    const res = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ channel: target, text }),
      signal: AbortSignal.timeout(10_000),
    });
    const json: any = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      throw new Error(`Slack API ${json?.error ?? res.status}`);
    }
  }
}
