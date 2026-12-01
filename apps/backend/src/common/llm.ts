import { Logger } from '@nestjs/common';

/**
 * 公共 LLM 调用助手（P1 → 2026-12-01 升级为工作区级 BYO）。
 *
 * 配置来源（优先级从高到低）：
 *   1. 调用方传入的工作区配置（WorkspaceAiSetting，DB + 加密 key）
 *   2. 环境变量兜底：AI_API_KEY / AI_BASE_URL / AI_MODEL（保证未配置工作区也能跑）
 *
 * 安全：调用方只应发送结构化聚合数据（无个人敏感明细）；system prompt 固定；响应仅取文本。
 */

const logger = new Logger('Llm');

export interface LlmConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
}

export interface LlmCallOptions {
  temperature?: number;
  maxTokens?: number;
  /** 请求 JSON 模式响应（OpenAI response_format） */
  json?: boolean;
}

export type LlmResult = { ok: true; text: string } | { ok: false; reason?: string };

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';

/** 生效的 API Key：工作区配置优先，env 兜底 */
function resolveApiKey(config?: LlmConfig | null): string | null {
  return config?.apiKey?.trim() || process.env.AI_API_KEY?.trim() || null;
}

export function llmEnabled(config?: LlmConfig | null): boolean {
  return Boolean(resolveApiKey(config));
}

/**
 * 是否允许 AI 端点指向私网（本地 Ollama / 内网网关）。
 * 独立开关：webhook 的私网豁免不该顺带把 AI 出站也放开。
 * 两个都认，兼容已经用 WEBHOOK_ALLOW_PRIVATE_NETWORK 的环境。
 */
export function aiPrivateEndpointAllowed(): boolean {
  return (
    process.env.AI_ALLOW_PRIVATE_ENDPOINT === 'true' ||
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORK === 'true'
  );
}

/** 生效的 baseUrl / model（工作区配置优先，env 兜底） */
export function resolveEndpoint(config?: LlmConfig | null): { baseUrl: string; model: string } {
  return {
    baseUrl: (config?.baseUrl || process.env.AI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: config?.model || process.env.AI_MODEL || DEFAULT_MODEL,
  };
}

/**
 * 出站端点的轻量形状校验（不做 DNS，避免每次调用都查一次）。
 * 完整校验（含 DNS rebinding）在保存配置时用 assertSafeOutboundUrl 做一次。
 * 这里防的是「DB 被直接改写 / env 配错」导致请求打到内网。
 */
function assertEndpointShape(baseUrl: string): void {
  if (aiPrivateEndpointAllowed()) return; // 本地模型（Ollama 等）显式豁免
  let u: URL;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new Error('AI_BASE_URL is not a valid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('AI_BASE_URL must be http/https');
  }
  if (u.username || u.password) throw new Error('AI_BASE_URL must not contain credentials');
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (host === 'localhost' || host === 'metadata' || host === 'metadata.google.internal') {
    throw new Error('AI_BASE_URL host is blocked');
  }
  // 字面量私网 IPv4 直接拒绝（域名交给保存时的完整校验）
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const priv =
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);
    if (priv) throw new Error('AI_BASE_URL targets a private/blocked IP');
  }
}

/**
 * OpenAI 兼容 chat completions 调用。
 * 缺 key / 校验失败 / 调用失败一律返回 { ok:false }，绝不抛错——由上层降级。
 */
export async function callLlm(
  system: string,
  user: string,
  opts?: LlmCallOptions,
  config?: LlmConfig | null,
): Promise<LlmResult> {
  const apiKey = resolveApiKey(config);
  if (!apiKey) return { ok: false, reason: 'AI service not configured' };
  const { baseUrl, model } = resolveEndpoint(config);
  try {
    assertEndpointShape(baseUrl);
  } catch (err: any) {
    logger.warn(`LLM endpoint rejected: ${err?.message}`);
    return { ok: false, reason: err?.message };
  }
  try {
    const temperature = opts?.temperature ?? 0.4;
    const maxTokens = opts?.maxTokens ?? 600;
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature,
        max_tokens: maxTokens,
        ...(opts?.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      logger.warn(`LLM call failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
      return { ok: false, reason: `HTTP ${res.status}` };
    }
    const data: any = await res.json();
    const choice = data?.choices?.[0];
    const text = choice?.message?.content?.trim() ?? '';
    if (!text) {
      // 2026-12-01：HTTP 200 但 content 为空——最常见是 max_tokens 被推理过程吃光
      // （deepseek-reasoner 等先输出 reasoning_content，content 需要额外额度），
      // 或模型把内容放进了 reasoning_content。把 finish_reason/usage 带出来便于定位。
      const finish = choice?.finish_reason ?? 'unknown';
      const hasReasoning = Boolean(choice?.message?.reasoning_content);
      logger.warn(
        `LLM empty content: model=${model} finish_reason=${finish} reasoning=${hasReasoning} usage=${JSON.stringify(
          data?.usage ?? {},
        )} keys=${Object.keys(choice?.message ?? {}).join(',')}`,
      );
      return {
        ok: false,
        reason: `empty content (finish_reason=${finish}${hasReasoning ? '; 模型只返回了推理内容' : ''})`,
      };
    }
    return { ok: true, text };
  } catch (err: any) {
    logger.warn(`LLM call error: ${err?.message}`);
    return { ok: false, reason: err?.message };
  }
}

/** 从 LLM 文本中提取 JSON（容忍 ```json 包裹 / 前后杂文），失败返回 null */
export function extractJson<T = any>(text: string): T | null {
  if (!text) return null;
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
