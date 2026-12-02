import { Injectable, Logger } from '@nestjs/common';

/**
 * 版本清单：一个公开静态 JSON，客户端只读取、不上报任何数据。
 * 形如 `{ "latest": "1.0.5", "minVersion": "1.0.0", "changelog": "...", "releasedAt": "..." }`
 */
export interface VersionManifest {
  latest: string;
  minVersion?: string;
  changelog?: string;
  releasedAt?: string;
}

/**
 * 默认数据源候选：同一份 version.json 的多个镜像，并行请求、谁先成功用谁。
 *
 * 顺序按 2026-12-02 国内实测结果排（本机开加速器后测）：
 * - raw.githubusercontent.com  1.2s 可达（最快）
 * - fastly.jsdelivr.net        5.4s 可达（备用）
 * - cdn.jsdelivr.net           ECONNRESET（主域名在国内常被重置，留作兜底）
 * Gitee 镜像在仓库建好后可加回：https://gitee.com/<user>/<repo>/raw/main/version.json
 *
 * 注意：分支文件有 CDN 缓存（jsDelivr 约 12h），发布新版本后提示可能延迟，属预期。
 */
const DEFAULT_MANIFEST_URLS = [
  'https://raw.githubusercontent.com/fanxs2026/pinecone/main/version.json',
  'https://fastly.jsdelivr.net/gh/fanxs2026/pinecone@main/version.json',
  'https://cdn.jsdelivr.net/gh/fanxs2026/pinecone@main/version.json',
];

/** 成功结果缓存 6 小时；失败只缓存 10 分钟（避免每次请求都打网络，又不会长期卡在失败态）。 */
const MANIFEST_TTL_MS = 6 * 60 * 60 * 1000;
const MANIFEST_FAIL_TTL_MS = 10 * 60 * 1000;
const MANIFEST_TIMEOUT_MS = 3000;

/**
 * 更新检查（单向读取版本清单）。
 *
 * 设计取舍（2026-12-02）：
 * - **不设接收端**：客户端只是 GET 一个公开 JSON，不携带 instanceId / 版本 / 版本类型，
 *   服务端侧收不到任何东西 —— 性质和「查 npm 有没有新版本」一致，没有遥测争议。
 * - **拿不到清单就不报新版本**：网络不通、内网、CDN 故障时一律 `updateAvailable: false`，
 *   绝不回落到硬编码版本号（历史 bug：`|| '3.1.0'` 让所有实例都被告知有 3.1.0 可升级）。
 * - **不阻塞启动**：模块初始化时 fire-and-forget，超时 3s 且失败静默。
 * - **零数据库写入**：本实例不再记录任何心跳。
 *
 * 历史沿革：11-28 下线 `POST /telemetry/ping` 与平台级查询接口；12-02 删除
 * `telemetry_reports` 与 `instance_heartbeats` 两张表（后者只写不读，无消费方）。
 */
@Injectable()
export class TelemetryService {
  private readonly logger = new Logger(TelemetryService.name);
  private manifestCache: { at: number; data: VersionManifest | null } | null = null;

  /**
   * GET /updates/check —— 实例侧调用，返回最新版本信息。
   * 数据来自公开清单，不写库、不外发；旧客户端残留的查询参数会被忽略。
   */
  async checkUpdate() {
    const current = this.currentVersion();
    const manifest = await this.fetchManifest();

    return {
      latest: manifest?.latest || current,
      minVersion: manifest?.minVersion ?? null,
      changelog: manifest?.changelog ?? '',
      releasedAt: manifest?.releasedAt ?? null,
      updateAvailable: manifest ? this.isNewer(manifest.latest, current) : false,
      checkIntervalHours: 24,
      source: manifest ? 'manifest' : 'unavailable',
    };
  }

  /** 读取版本清单（带缓存）。任何失败都返回 null，调用方据此降级。 */
  private async fetchManifest(): Promise<VersionManifest | null> {
    const now = Date.now();
    if (this.manifestCache) {
      const ttl = this.manifestCache.data ? MANIFEST_TTL_MS : MANIFEST_FAIL_TTL_MS;
      if (now - this.manifestCache.at < ttl) return this.manifestCache.data;
    }

    let data: VersionManifest | null = null;
    try {
      data = await this.fetchFromSources();
    } catch {
      data = null;
    }

    this.manifestCache = { at: now, data };
    if (!data) {
      this.logger.warn('Version manifest unavailable — update check skipped (offline or blocked)');
    }
    return data;
  }

  /**
   * 并行请求候选源，最先成功者胜出；全部失败则抛错。
   * 配了 UPDATE_MANIFEST_URL 就只认它（自建镜像/内网源不被默认源污染）。
   */
  private async fetchFromSources(): Promise<VersionManifest> {
    const custom = (process.env.UPDATE_MANIFEST_URL || '').trim();
    const urls = custom ? [custom] : DEFAULT_MANIFEST_URLS;
    return Promise.any(urls.map((u) => this.fetchOne(u)));
  }

  private async fetchOne(url: string): Promise<VersionManifest> {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = this.normalizeManifest(await res.json());
    if (!data) throw new Error('invalid manifest payload');
    return data;
  }

  /** 校验清单结构；格式不对就当作不可用，避免把脏数据当成版本号。 */
  private normalizeManifest(raw: unknown): VersionManifest | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const latest = typeof o.latest === 'string' ? o.latest.trim() : '';
    if (!/^\d+\.\d+\.\d+/.test(latest)) return null;
    return {
      latest,
      minVersion: typeof o.minVersion === 'string' ? o.minVersion : undefined,
      changelog: typeof o.changelog === 'string' ? o.changelog : undefined,
      releasedAt: typeof o.releasedAt === 'string' ? o.releasedAt : undefined,
    };
  }

  /** 当前实例版本：打包时写入 APP_VERSION；开发环境未配置则为 0.0.0（不谎报）。 */
  private currentVersion(): string {
    return (process.env.APP_VERSION || '0.0.0').trim();
  }

  private isNewer(latest: string, current: string): boolean {
    const parse = (v: string) => v.split('.').map((n) => parseInt(n, 10) || 0);
    const a = parse(latest);
    const b = parse(current);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x !== y) return x > y;
    }
    return false;
  }

  // ===== 本实例侧：启动任务 =====

  /**
   * 启动时调用：只做更新检查。
   * 默认开启（DISABLE_UPDATE_CHECK=true 可关），读取公开版本清单，不发任何数据。
   */
  async runStartupTasks() {
    await this.updateCheckOnStartup();
  }

  private async updateCheckOnStartup() {
    if (process.env.DISABLE_UPDATE_CHECK === 'true') return;

    const current = this.currentVersion();
    const manifest = await this.fetchManifest();
    if (!manifest) return;

    if (this.isNewer(manifest.latest, current)) {
      this.logger.log(`Update available: ${manifest.latest} (current ${current})`);
    }
  }
}
