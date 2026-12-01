import { create } from 'zustand';
import { apiBaseUrl } from '@/lib/runtime-config';

/**
 * 版本信息 store（社区版 / 企业版）。
 *
 * 数据来自后端公开接口 GET /api/bootstrap（无需登录）：
 *   { edition: 'community' | 'enterprise', enterpriseFeatures: ['sso', ...] }
 *
 * 前端只做「可见性」过滤（菜单/入口/页签隐藏）——真正的安全防线是
 * 后端 @EnterpriseFeature 403 拦截。社区版部署下企业功能完全不可见。
 */
export type PineEdition = 'community' | 'enterprise';

interface EditionState {
  edition: PineEdition;
  enterpriseFeatures: string[];
  loaded: boolean;
  loadBootstrap: () => Promise<void>;
}

export const useEditionStore = create<EditionState>()((set) => ({
  edition: 'community',
  enterpriseFeatures: [],
  loaded: false,
  loadBootstrap: async () => {
    try {
      const base = apiBaseUrl();
      const r = await fetch(`${base}/bootstrap`, { cache: 'no-store' });
      if (!r.ok) {
        // 2026-12-01 修复：无论成功失败都要把 loaded 置 true。
        // 否则 Bootstrap 失败（反代配错/5xx）时 loaded 永远是 false，
        // 依赖它的 EnterpriseGate 会永久停在骨架屏，用户看不到任何解释。
        set({ loaded: true });
        return;
      }
      const data = await r.json();
      set({
        edition: data.edition === 'enterprise' ? 'enterprise' : 'community',
        enterpriseFeatures: Array.isArray(data.enterpriseFeatures) ? data.enterpriseFeatures : [],
        loaded: true,
      });
    } catch {
      // 网络失败 → 保持 community（fail-closed），但同样标记已加载，避免界面卡死
      set({ loaded: true });
    }
  },
}));

/**
 * 判断某企业功能是否可用（**组件内使用，响应式**）。
 *
 * 2026-12-01 修复：原实现是普通函数却用了 use 前缀，且内部 `getState()` 读快照——
 * 在组件里调用不会随版本变化重新渲染，会误导后续维护者。现改为真 hook。
 *
 * 语义：企业版 **且** bootstrap 下发的清单包含该功能（清单为空时一律 false，fail-closed）。
 */
export function useEnterpriseFeature(feature: string): boolean {
  const edition = useEditionStore((s) => s.edition);
  const features = useEditionStore((s) => s.enterpriseFeatures);
  return edition === 'enterprise' && features.includes(feature);
}

/**
 * 同上，但供**非组件代码**（工具函数、事件回调、条件分支）使用——读当前快照，非响应式。
 * 组件里请用上面的 `useEnterpriseFeature`。
 */
export function isEnterpriseFeatureEnabled(feature: string): boolean {
  const { edition, enterpriseFeatures } = useEditionStore.getState();
  return edition === 'enterprise' && enterpriseFeatures.includes(feature);
}
