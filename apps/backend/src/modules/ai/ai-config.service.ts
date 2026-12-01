import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { encryptSecret, decryptSecret } from '../../common/utils/secret-cipher';
import { assertSafeOutboundUrl } from '../../common/utils/ssrf-guard';
import { callLlm, resolveEndpoint, aiPrivateEndpointAllowed, type LlmConfig } from '../../common/llm';

export interface AiConfigView {
  /** 是否具备可用 key（DB 或 env 任一） */
  configured: boolean;
  source: 'db' | 'env' | 'none';
  enabled: boolean;
  baseUrl: string;
  model: string;
  /** 是否已保存 key（永不返回明文） */
  hasKey: boolean;
  /** 掩码后的 key，如 ••••a1b2 */
  apiKeyMasked: string | null;
}

export interface SaveAiConfigDto {
  baseUrl?: string;
  model?: string;
  /** 留空 = 保留已存 key；填写 = 覆盖 */
  apiKey?: string;
  /** 显式清除已存 key（回退到 .env） */
  clearApiKey?: boolean;
  enabled?: boolean;
}

export interface AiTestResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  model?: string;
}

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';

function maskKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••';
  return `••••${trimmed.slice(-4)}`;
}

/**
 * 工作区级 AI 配置（BYO Endpoint，2026-12-01）。
 *
 * - 存储：workspace_ai_settings，API Key 经 secret-cipher（AES-256-GCM）加密
 * - 优先级：工作区 DB 配置 > .env 兜底（保证未配置的工作区仍可用实例级 key）
 * - 安全：baseUrl 由用户提供且服务端会主动请求 → 保存/测试时过 SSRF 校验（含 DNS）
 *   本地模型（Ollama 等）需显式设置 WEBHOOK_ALLOW_PRIVATE_NETWORK=true 放行
 */
@Injectable()
export class AiConfigService {
  private readonly logger = new Logger(AiConfigService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async loadRow(workspaceId: string) {
    try {
      return await this.prisma.workspaceAiSetting.findUnique({ where: { workspaceId } });
    } catch (err: any) {
      // 迁移未应用等异常不应阻断 AI 降级路径
      this.logger.warn(`load ai setting failed: ${err?.message}`);
      return null;
    }
  }

  private safeDecrypt(enc: string | null | undefined): string | null {
    if (!enc) return null;
    try {
      return decryptSecret(enc);
    } catch (err: any) {
      this.logger.warn(`decrypt ai key failed: ${err?.message}`);
      return null;
    }
  }

  /** 运行时配置（内部用）：工作区 DB 优先，env 兜底；未配置返回 null */
  async getRunConfig(workspaceId: string): Promise<LlmConfig | null> {
    const row = await this.loadRow(workspaceId);
    if (row) {
      if (!row.enabled) return null;
      const apiKey = this.safeDecrypt(row.apiKeyEnc) || process.env.AI_API_KEY || null;
      if (!apiKey) return null;
      return { apiKey, baseUrl: row.baseUrl, model: row.model };
    }
    const envKey = process.env.AI_API_KEY;
    if (envKey) {
      return { apiKey: envKey, baseUrl: process.env.AI_BASE_URL, model: process.env.AI_MODEL };
    }
    return null;
  }

  /** 前端视图（脱敏） */
  async getView(workspaceId: string): Promise<AiConfigView> {
    const row = await this.loadRow(workspaceId);
    if (row) {
      const key = this.safeDecrypt(row.apiKeyEnc);
      const envKey = process.env.AI_API_KEY;
      const effectiveKey = key ?? envKey ?? null;
      return {
        configured: Boolean(effectiveKey) && row.enabled,
        source: 'db',
        enabled: row.enabled,
        baseUrl: row.baseUrl,
        model: row.model,
        hasKey: Boolean(effectiveKey),
        apiKeyMasked: effectiveKey ? maskKey(effectiveKey) : null,
      };
    }
    const envKey = process.env.AI_API_KEY;
    const { baseUrl, model } = resolveEndpoint(null);
    return {
      configured: Boolean(envKey),
      source: envKey ? 'env' : 'none',
      enabled: true,
      baseUrl,
      model,
      hasKey: Boolean(envKey),
      apiKeyMasked: envKey ? maskKey(envKey) : null,
    };
  }

  /** 校验用户提供的 baseUrl（SSRF 含 DNS）并归一化 */
  private async normalizeBaseUrl(raw: string | undefined, fallback: string): Promise<string> {
    const value = (raw ?? '').trim() || fallback;
    const normalized = value.replace(/\/+$/, '');
    await assertSafeOutboundUrl(normalized, aiPrivateEndpointAllowed());
    return normalized;
  }

  async saveConfig(workspaceId: string, dto: SaveAiConfigDto, userId: string): Promise<AiConfigView> {
    const existing = await this.loadRow(workspaceId);
    const baseFallback = existing?.baseUrl || process.env.AI_BASE_URL || DEFAULT_BASE_URL;
    const baseUrl = await this.normalizeBaseUrl(dto.baseUrl ?? existing?.baseUrl, baseFallback);

    const model = (dto.model ?? existing?.model ?? process.env.AI_MODEL ?? DEFAULT_MODEL).trim();
    if (!model) throw new BadRequestException('Model name is required');
    if (model.length > 120) throw new BadRequestException('Model name is too long');

    let apiKeyEnc: string | null | undefined;
    if (dto.clearApiKey) {
      apiKeyEnc = null;
    } else if (dto.apiKey && dto.apiKey.trim().length > 0) {
      const key = dto.apiKey.trim();
      if (key.length < 8 || key.length > 4096) {
        throw new BadRequestException('API key length looks invalid');
      }
      try {
        apiKeyEnc = encryptSecret(key);
      } catch (err: any) {
        // 生产环境未配置 FIELD_ENCRYPTION_SECRET 时 deriveKey() 会抛，
        // 直接冒出去是 500「内部错误」，用户完全不知道该怎么修。
        this.logger.error(`encrypt ai key failed: ${err?.message}`);
        throw new BadRequestException(
          '无法加密保存 API Key：服务端未正确配置 FIELD_ENCRYPTION_SECRET（请运维检查部署环境变量）',
        );
      }
    } else {
      // 未提供新 key：沿用已存密文（undefined = 不改动）
      apiKeyEnc = existing?.apiKeyEnc ?? null;
    }

    const enabled = dto.enabled ?? existing?.enabled ?? true;

    await this.prisma.workspaceAiSetting.upsert({
      where: { workspaceId },
      create: { workspaceId, baseUrl, model, apiKeyEnc, enabled, updatedById: userId },
      update: { baseUrl, model, apiKeyEnc, enabled, updatedById: userId },
    });

    return this.getView(workspaceId);
  }

  /**
   * 连通性测试：优先用请求里填的（还没保存的）值，否则用已保存/环境配置。
   * 只发一个极短 prompt，验证 URL 可达 + key 有效 + 模型名正确。
   */
  async testConfig(
    workspaceId: string,
    override?: { baseUrl?: string; model?: string; apiKey?: string },
  ): Promise<AiTestResult> {
    const existing = await this.loadRow(workspaceId);
    const storedKey = this.safeDecrypt(existing?.apiKeyEnc) || process.env.AI_API_KEY || null;
    const apiKey = override?.apiKey?.trim() || storedKey;
    if (!apiKey) {
      return { ok: false, message: '请先填写 API Key' };
    }

    const rawBase = (override?.baseUrl ?? '').trim() || existing?.baseUrl || process.env.AI_BASE_URL || DEFAULT_BASE_URL;
    let baseUrl: string;
    try {
      baseUrl = await this.normalizeBaseUrl(rawBase, DEFAULT_BASE_URL);
    } catch (err: any) {
      return { ok: false, message: `端点地址不合法：${err?.response?.message ?? err?.message ?? 'unknown'}` };
    }
    const model = ((override?.model ?? '').trim() || existing?.model || process.env.AI_MODEL || DEFAULT_MODEL).trim();

    const startedAt = Date.now();
    // max_tokens 必须留够：推理型模型（deepseek-reasoner 等）会先消耗额度在 reasoning_content 上，
    // 16 tokens 时 content 直接为空 → 误判成"连接失败"。
    const res = await callLlm(
      'You are a connectivity probe. Reply with exactly: OK',
      'ping',
      { maxTokens: 256, temperature: 0 },
      { apiKey, baseUrl, model },
    );
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      return { ok: true, message: `连接成功（${model}，${latencyMs}ms）`, latencyMs, model };
    }
    // 能走到这里说明 HTTP 是 2xx（401/404/400 会在 callLlm 里带出 HTTP 码），
    // 即端点与密钥基本可用，问题出在模型本身不吐文本。
    if (res.reason?.includes('empty content')) {
      return {
        ok: false,
        message: `端点与密钥可用，但模型「${model}」没有返回文本（${res.reason}）。推理型模型可改用 deepseek-chat；若模型名有误请核对后保存。`,
        latencyMs,
        model,
      };
    }
    return { ok: false, message: `连接失败：${res.reason ?? '未知错误'}`, latencyMs, model };
  }
}
