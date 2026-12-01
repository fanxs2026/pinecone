import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 版本判定 store 测试（2026-12-01）。
 *
 * 重点覆盖本轮修复的两个点：
 *   1. `loadBootstrap` 的**失败分支也必须置 loaded=true**——否则 EnterpriseGate
 *      会永久停在骨架屏（社区版 /okr 打不开、也不给提示）。
 *   2. `isEnterpriseFeatureEnabled` 的判定语义：企业版 **且** 清单包含该功能；清单为空 fail-closed。
 *
 * 注：`useEnterpriseFeature` 是 hook，其响应式订阅由 zustand 保证；node 环境无 DOM，
 * 这里测与其共用同一判定条件的 `isEnterpriseFeatureEnabled`，避免为了一个 hook 引入 jsdom。
 */
vi.mock('@/lib/runtime-config', () => ({
  apiBaseUrl: () => 'http://test.local/api',
}));

const { useEditionStore, isEnterpriseFeatureEnabled } = await import('@/stores/edition-store');

const reset = () =>
  useEditionStore.setState({ edition: 'community', enterpriseFeatures: [], loaded: false });

const mockFetch = (impl: () => Promise<any>) => {
  globalThis.fetch = vi.fn(impl) as any;
};

describe('edition-store.loadBootstrap', () => {
  beforeEach(() => {
    reset();
    vi.restoreAllMocks();
  });

  it('企业版：解析 edition 与功能清单，loaded=true', async () => {
    mockFetch(async () => ({
      ok: true,
      json: async () => ({ edition: 'enterprise', enterpriseFeatures: ['okr', 'trash'] }),
    }));

    await useEditionStore.getState().loadBootstrap();

    const s = useEditionStore.getState();
    expect(s.edition).toBe('enterprise');
    expect(s.enterpriseFeatures).toEqual(['okr', 'trash']);
    expect(s.loaded).toBe(true);
  });

  it('社区版：edition=community，清单为空', async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ edition: 'community', enterpriseFeatures: [] }) }));

    await useEditionStore.getState().loadBootstrap();

    const s = useEditionStore.getState();
    expect(s.edition).toBe('community');
    expect(s.enterpriseFeatures).toEqual([]);
    expect(s.loaded).toBe(true);
  });

  it('接口 5xx：保持 community 但 loaded 必须为 true（否则 EnterpriseGate 永久骨架屏）', async () => {
    mockFetch(async () => ({ ok: false, status: 503 }));

    await useEditionStore.getState().loadBootstrap();

    const s = useEditionStore.getState();
    expect(s.edition).toBe('community');
    expect(s.loaded).toBe(true); // ← 本轮修复的核心断言
  });

  it('网络异常：保持 community 但 loaded 必须为 true', async () => {
    mockFetch(async () => {
      throw new Error('network down');
    });

    await useEditionStore.getState().loadBootstrap();

    const s = useEditionStore.getState();
    expect(s.edition).toBe('community');
    expect(s.loaded).toBe(true); // ← 本轮修复的核心断言
  });

  it('返回值字段异常时按社区版兜底（fail-closed）', async () => {
    mockFetch(async () => ({ ok: true, json: async () => ({ edition: 'whatever', enterpriseFeatures: 'not-array' }) }));

    await useEditionStore.getState().loadBootstrap();

    const s = useEditionStore.getState();
    expect(s.edition).toBe('community');
    expect(s.enterpriseFeatures).toEqual([]);
    expect(s.loaded).toBe(true);
  });
});

describe('isEnterpriseFeatureEnabled 判定语义', () => {
  beforeEach(() => {
    reset();
    vi.restoreAllMocks();
  });

  it('社区版一律 false（即使清单被注入）', () => {
    useEditionStore.setState({ edition: 'community', enterpriseFeatures: ['okr'], loaded: true });
    expect(isEnterpriseFeatureEnabled('okr')).toBe(false);
  });

  it('企业版且清单包含该功能 → true', () => {
    useEditionStore.setState({ edition: 'enterprise', enterpriseFeatures: ['okr'], loaded: true });
    expect(isEnterpriseFeatureEnabled('okr')).toBe(true);
  });

  it('企业版但清单没有该功能 → false', () => {
    useEditionStore.setState({ edition: 'enterprise', enterpriseFeatures: ['trash'], loaded: true });
    expect(isEnterpriseFeatureEnabled('okr')).toBe(false);
  });

  it('企业版但清单为空 → false（fail-closed）', () => {
    useEditionStore.setState({ edition: 'enterprise', enterpriseFeatures: [], loaded: true });
    expect(isEnterpriseFeatureEnabled('okr')).toBe(false);
  });

  it('AI 已开放社区版：不应再作为企业功能被判断', () => {
    useEditionStore.setState({ edition: 'community', enterpriseFeatures: [], loaded: true });
    expect(isEnterpriseFeatureEnabled('ai')).toBe(false);
    // 社区版 AI 可用与否由后端是否注册模块决定，不再走 edition 判定
  });
});
