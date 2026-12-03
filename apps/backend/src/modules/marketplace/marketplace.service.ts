import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import {
  validateManifest,
  executePluginHook,
  executePluginFunction,
  normalizePluginConfig,
  type PluginManifest,
  type PluginHookResult,
} from './plugin-runtime';
import { PLUGIN_REGISTRY, findPlugin } from './plugins';
import { assertSafeOutboundUrl, isPrivateNetworkAllowed } from '../../common/utils/ssrf-guard';

/**
 * I11 插件市场（2026-08-18 骨架）+ G11 插件 SDK 真实分发（2026-08-19）
 * + 5 个插件全部落地（2026-12-03）。
 *
 * 结构：
 * - 注册表（plugins/）：每个插件自带可执行沙箱代码 + 声明式配置字段 + 能力标签
 * - 安装/卸载/配置：工作区级安装记录（installed_plugins）
 * - 事件分发：outbox 消费者（PluginEventDispatcherService）认领事件 → 插件 onEvent
 * - 副作用：插件无 I/O 能力，HTTP 请求由宿主按插件返回的规格代发（SSRF + 超时 + 加签）
 */

/** 连通性测试用的合成事件（不写 outbox） */
const SAMPLE_EVENT = {
  eventName: 'STORY.CREATED',
  action: 'CREATED',
  entityType: 'STORY',
  entityId: '00000000-0000-0000-0000-000000000000',
  payload: {
    code: 'DEMO-T-1',
    title: '插件连通性测试事件',
    status: 'OPEN',
    priority: 'P2',
    assigneeName: '测试用户',
  },
};

@Injectable()
export class MarketplaceService {
  private readonly logger = new Logger(MarketplaceService.name);

  constructor(private prisma: PrismaService) {}

  /** 清单 + 当前工作区安装状态（不含 code，避免泄露实现） */
  async list(workspaceId: string) {
    const installed = await this.prisma.installedPlugin.findMany({
      where: { workspaceId },
      select: { pluginId: true, version: true, createdAt: true, config: true },
    });
    const installedMap = new Map(installed.map((i) => [i.pluginId, i]));
    return PLUGIN_REGISTRY.map(({ code, ...p }) => {
      const row = installedMap.get(p.id);
      const config = (row?.config ?? {}) as Record<string, unknown>;
      return {
        ...p,
        executable: !!code,
        configFields: p.configFields ?? [],
        capabilities: p.capabilities ?? [],
        hooks: p.hooks,
        functions: p.functions ?? [],
        installed: !!row,
        installedAt: row?.createdAt ?? null,
        // 前端只用它判断「是否已配置」，不回传完整配置（含可能的密钥）
        configured: !!row && Object.keys(config).length > 0,
      };
    });
  }

  /** 已安装插件列表 */
  async installed(workspaceId: string) {
    return this.prisma.installedPlugin.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** 安装插件 */
  async install(workspaceId: string, pluginId: string, userId: string) {
    const manifest = findPlugin(pluginId);
    if (!manifest) throw new NotFoundException('Plugin not found in registry');
    if (!validateManifest(manifest)) throw new BadRequestException('Plugin manifest invalid');
    const existing = await this.prisma.installedPlugin.findUnique({
      where: { workspaceId_pluginId: { workspaceId, pluginId } },
    });
    if (existing) throw new BadRequestException('Plugin already installed');
    return this.prisma.installedPlugin.create({
      data: {
        workspaceId,
        pluginId,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        installedById: userId,
      },
    });
  }

  /** 卸载插件（配置随行删除；插件产生的业务数据不动） */
  async uninstall(workspaceId: string, pluginId: string) {
    await this.prisma.installedPlugin.deleteMany({ where: { workspaceId, pluginId } });
    return { ok: true };
  }

  private async requireInstalled(workspaceId: string, pluginId: string) {
    const manifest = findPlugin(pluginId);
    if (!manifest) throw new NotFoundException('Plugin not found in registry');
    const row = await this.prisma.installedPlugin.findUnique({
      where: { workspaceId_pluginId: { workspaceId, pluginId } },
    });
    if (!row) throw new NotFoundException('Plugin not installed');
    return { manifest, row };
  }

  /** 读取配置（密码类字段置空并标记已设置，避免回显密钥） */
  async getConfig(workspaceId: string, pluginId: string) {
    const { manifest, row } = await this.requireInstalled(workspaceId, pluginId);
    const stored = (row.config ?? {}) as Record<string, unknown>;
    const fields = manifest.configFields ?? [];
    const config: Record<string, unknown> = {};
    const secretSet: Record<string, boolean> = {};
    for (const field of fields) {
      const value = stored[field.key];
      if (field.type === 'password') {
        config[field.key] = '';
        secretSet[field.key] = typeof value === 'string' && value.length > 0;
      } else {
        config[field.key] = value ?? field.default ?? '';
      }
    }
    return { pluginId, configFields: fields, config, secretSet };
  }

  /** 更新配置：按声明字段校验 + URL 走 SSRF 校验 + 密码字段留空则保留原值 */
  async updateConfig(workspaceId: string, pluginId: string, input: Record<string, unknown>) {
    const { manifest, row } = await this.requireInstalled(workspaceId, pluginId);
    const fields = manifest.configFields ?? [];
    if (fields.length === 0) throw new BadRequestException('该插件没有可配置项');

    const previous = (row.config ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...input };
    for (const field of fields) {
      if (field.type === 'password') {
        const incoming = merged[field.key];
        if (incoming === undefined || incoming === null || String(incoming).trim() === '') {
          merged[field.key] = previous[field.key];
        }
      }
    }

    let normalized: Record<string, unknown>;
    try {
      normalized = normalizePluginConfig(fields, merged);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    // 出站 URL 先过 SSRF 白名单（宿主代发是唯一出网通道）
    for (const field of fields) {
      if (field.type === 'url' && typeof normalized[field.key] === 'string' && normalized[field.key]) {
        await assertSafeOutboundUrl(String(normalized[field.key]), isPrivateNetworkAllowed());
      }
    }
    // 空值清理（未填的非必填字段不留空串）
    for (const key of Object.keys(normalized)) {
      if (normalized[key] === '') delete normalized[key];
    }

    await this.prisma.installedPlugin.update({
      where: { id: row.id },
      data: { config: normalized as object },
    });
    return this.getConfig(workspaceId, pluginId);
  }

  /**
   * 配置试渲染：调用插件 preview 函数（纯逻辑、不出网），用于模板调试。
   */
  async preview(workspaceId: string, pluginId: string) {
    const { manifest, row } = await this.requireInstalled(workspaceId, pluginId);
    if (!manifest.functions?.includes('preview')) {
      throw new BadRequestException('该插件不支持预览');
    }
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true } });
    const result = await executePluginFunction(manifest.code, 'preview', {
      ...SAMPLE_EVENT,
      workspaceId,
      workspaceName: workspace?.name ?? '',
      occurredAt: new Date().toISOString(),
      config: (row.config ?? {}) as Record<string, unknown>,
    });
    if (!result) throw new BadRequestException('插件未返回预览结果');
    return result;
  }

  /**
   * 连通性测试：用合成事件跑一遍 onEvent 钩子并真实投递（不写 outbox）。
   * 返回投递结果，便于用户确认地址/模板是否正确。
   */
  async test(workspaceId: string, pluginId: string) {
    const { manifest, row } = await this.requireInstalled(workspaceId, pluginId);
    if (!manifest.hooks.includes('onEvent')) throw new BadRequestException('该插件不处理事件');
    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    const spec = await executePluginHook(manifest.code, 'onEvent', {
      ...SAMPLE_EVENT,
      workspaceId,
      workspaceName: workspace?.name ?? '',
      occurredAt: new Date().toISOString(),
      config: (row.config ?? {}) as Record<string, unknown>,
    });
    if (!spec || !spec.url) {
      throw new BadRequestException('插件未返回投递目标：请检查 Webhook 地址是否已配置、事件过滤是否命中');
    }
    await this.hostNotify(spec);
    return { ok: true, url: this.maskUrl(spec.url), method: spec.method ?? 'POST' };
  }

  /**
   * 事件分发：工作区已安装插件 → 沙箱 onEvent 钩子。
   * 钩子返回值含 url 时由宿主代发 HTTP（SSRF 校验 + 3s 超时 + 按需加签），
   * 沙箱本身无网络能力。单插件失败不影响宿主。
   */
  async dispatchEvent(
    workspaceId: string | null,
    eventName: string,
    payload: unknown,
    meta: { entityId?: string | null; occurredAt?: string } = {},
  ) {
    if (!workspaceId) return;
    const installed = await this.prisma.installedPlugin.findMany({ where: { workspaceId } });
    if (installed.length === 0) return;

    const candidates = installed.filter((p) => {
      const manifest = findPlugin(p.pluginId);
      return !!manifest?.code && manifest.hooks.includes('onEvent');
    });
    if (candidates.length === 0) return;

    const workspace = await this.prisma.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } });
    const occurredAt = meta.occurredAt ?? new Date().toISOString();
    const [entityType, action = ''] = eventName.split('.');

    for (const p of candidates) {
      const manifest = findPlugin(p.pluginId) as PluginManifest;
      try {
        const outcome = await executePluginHook(manifest.code, 'onEvent', {
          eventName,
          action,
          entityType,
          entityId: meta.entityId ?? null,
          workspaceId,
          workspaceName: workspace?.name ?? '',
          occurredAt,
          payload,
          config: (p.config ?? {}) as Record<string, unknown>,
        });
        if (outcome && typeof outcome.url === 'string' && outcome.url.trim()) {
          await this.hostNotify(outcome);
        }
        this.logger.log(`[plugin] ${p.pluginId} handled ${eventName}`);
      } catch (e) {
        this.logger.warn(`[plugin] ${p.pluginId} failed on ${eventName}: ${(e as Error).message}`);
      }
    }
  }

  /** 宿主代理 HTTP 通知（出站唯一通道：SSRF 校验 + 3s 超时 + 可选加签） */
  private async hostNotify(spec: PluginHookResult): Promise<void> {
    let target = spec.url!;
    let body = spec.body ?? '';
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(spec.headers ?? {}) };

    if (spec.sign?.secret) {
      const timestamp = Date.now();
      if (spec.sign.scheme === 'dingtalk') {
        const sign = createHmac('sha256', spec.sign.secret)
          .update(`${timestamp}\n${spec.sign.secret}`)
          .digest('base64');
        const joiner = target.includes('?') ? '&' : '?';
        target = `${target}${joiner}timestamp=${timestamp}&sign=${encodeURIComponent(sign)}`;
      } else if (spec.sign.scheme === 'feishu') {
        const stringToSign = `${timestamp}\n${spec.sign.secret}`;
        const sign = createHmac('sha256', stringToSign).update('').digest('base64');
        try {
          const parsed = JSON.parse(body || '{}');
          parsed.timestamp = String(timestamp);
          parsed.sign = sign;
          body = JSON.stringify(parsed);
        } catch {
          // 非 JSON 消息体不加签（保持原样投递）
        }
      }
    }

    await assertSafeOutboundUrl(target, isPrivateNetworkAllowed());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3_000);
    try {
      const res = await fetch(target, {
        method: spec.method ?? 'POST',
        headers,
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`webhook responded ${res.status}`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** 日志里隐藏 URL 中的 key/token */
  private maskUrl(url: string): string {
    try {
      const u = new URL(url);
      for (const key of ['key', 'access_token', 'token', 'sign']) {
        if (u.searchParams.has(key)) u.searchParams.set(key, '***');
      }
      return u.toString();
    } catch {
      return url;
    }
  }
}
