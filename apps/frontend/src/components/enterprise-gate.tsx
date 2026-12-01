'use client';

import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { useEditionStore } from '@/stores/edition-store';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Lock, ArrowLeft } from 'lucide-react';

/**
 * 企业版功能页面守卫（2026-12-01）。
 *
 * 背景：侧边栏与设置页签已按 edition 过滤，但**独立路由页面**（如 /okr、/trash）
 * 在社区版仍可直接访问——页面能渲染、点新建就 404（后端模块根本不存在），
 * 用户会以为是"填了没保存"。这里做统一兜底：社区版只显示说明，不渲染业务界面。
 *
 * 判定与后端 EnterpriseFeatureGuard 同口径：edition === 'enterprise' 才放行。
 */
export function EnterpriseGate({
  feature,
  featureName,
  children,
}: {
  /** 企业功能 key（与后端 ENTERPRISE_FEATURES 一致，如 'okr'） */
  feature: string;
  /** 已翻译的功能名，用于提示文案（调用方用自己的命名空间取，避免这里猜 key 归属） */
  featureName: string;
  children: ReactNode;
}) {
  const edition = useEditionStore((s) => s.edition);
  const loaded = useEditionStore((s) => s.loaded);
  const loadBootstrap = useEditionStore((s) => s.loadBootstrap);
  const t = useTranslations('enterpriseGate');
  const router = useRouter();

  // 兜底：通常 dashboard layout 已拉过 bootstrap，这里再确保一次（幂等）。
  // 配合 store 里"失败也置 loaded=true"，避免网络异常时永久停在骨架屏。
  useEffect(() => {
    if (!loaded) void loadBootstrap();
  }, [loaded, loadBootstrap]);

  // bootstrap 尚未返回：先占位，避免"社区版提示"闪一下又变成正常页面
  if (!loaded) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (edition === 'enterprise') return <>{children}</>;

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
          <div className="rounded-full bg-muted p-3">
            <Lock className="h-6 w-6 text-muted-foreground" />
          </div>
          <h2 className="text-base font-semibold">{t('title')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('desc', { feature: featureName })}
          </p>
          <p className="text-xs text-muted-foreground/70">{t('editionHint', { feature })}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => router.push('/')}>
            <ArrowLeft className="mr-1.5 h-3.5 w-3.5" />
            {t('backHome')}
          </Button>
        </div>
      </Card>
    </div>
  );
}

export default EnterpriseGate;
