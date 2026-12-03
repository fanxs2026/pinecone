'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { marketplaceApi, type MarketplacePlugin } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { useTranslations } from 'next-intl';
import { BarChart3, CheckCircle2, FileDown, PackagePlus, Send, Settings2, Trash2, Upload } from 'lucide-react';
import { PluginConfigDialog } from './marketplace/plugin-config-dialog';
import { ReportTemplatesDialog } from './marketplace/report-templates-dialog';
import { KbExportDialog } from './marketplace/kb-export-dialog';
import { JiraImportDialog } from './marketplace/jira-import-dialog';

type ActiveDialog =
  | { kind: 'config'; plugin: MarketplacePlugin }
  | { kind: 'report' }
  | { kind: 'kb' }
  | { kind: 'jira' }
  | null;

/**
 * I11 插件市场（2026-08-18 骨架 → 2026-12-03 五个插件全部可执行）。
 * 清单项的能力/配置字段全部由后端插件声明驱动：安装 → 配置 → 直接用。
 */
export function MarketplacePanel({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations('marketplace');
  const queryClient = useQueryClient();
  const [active, setActive] = useState<ActiveDialog>(null);

  const { data: plugins, isLoading } = useQuery({
    queryKey: ['marketplace', workspaceId],
    queryFn: () => marketplaceApi.list(workspaceId).then((r) => r.data),
    enabled: !!workspaceId,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['marketplace', workspaceId] });

  const installMutation = useMutation({
    mutationFn: (id: string) => marketplaceApi.install(workspaceId, id),
    onSuccess: () => {
      showToast(t('pluginInstalled'));
      invalidate();
    },
    onError: (e: unknown) => showToast(errorText(e)),
  });
  const uninstallMutation = useMutation({
    mutationFn: (id: string) => marketplaceApi.uninstall(workspaceId, id),
    onSuccess: () => {
      showToast(t('pluginRemoved'));
      invalidate();
    },
    onError: (e: unknown) => showToast(errorText(e)),
  });
  const testMutation = useMutation({
    mutationFn: (id: string) => marketplaceApi.test(workspaceId, id).then((r) => r.data),
    onSuccess: (res) => showToast(t('testOk', { url: res.url })),
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const installedCount = (plugins ?? []).filter((p) => p.installed).length;

  return (
    <>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <PackagePlus className="h-4 w-4" />
            {t('pluginMarketTitle')}
            {installedCount > 0 && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-normal text-emerald-600">
                {t('installedCount', { count: installedCount })}
              </span>
            )}
          </CardTitle>
          <CardDescription>{t('pluginMarketDesc')}</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading || !plugins ? (
            <Skeleton className="h-24 w-full" />
          ) : plugins.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t('pluginEmpty')}</p>
          ) : (
            <div className="space-y-2">
              {plugins.map((plugin) => (
                <div key={plugin.id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{plugin.name}</span>
                        <span className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                          v{plugin.version}
                        </span>
                        <span className="rounded bg-black/5 px-1.5 py-0.5 text-[11px] text-muted-foreground">{plugin.kind}</span>
                        {plugin.installed ? (
                          <span className="flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-600">
                            <CheckCircle2 className="h-3 w-3" />
                            {t('pluginInstalledLabel')}
                          </span>
                        ) : (
                          <span className="rounded bg-black/5 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {t('pluginNotInstalled')}
                          </span>
                        )}
                        {plugin.installed && plugin.configFields.length > 0 && (
                          <span
                            className={
                              plugin.configured
                                ? 'rounded bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-600'
                                : 'rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-600'
                            }
                          >
                            {plugin.configured ? t('configured') : t('needConfig')}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{plugin.description}</p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {!plugin.installed ? (
                        <Button size="sm" onClick={() => installMutation.mutate(plugin.id)} disabled={installMutation.isPending}>
                          {t('pluginInstall')}
                        </Button>
                      ) : (
                        <>
                          {plugin.capabilities.includes('report-templates') && (
                            <Button size="sm" variant="outline" onClick={() => setActive({ kind: 'report' })}>
                              <BarChart3 className="mr-1 h-3 w-3" />
                              {t('openReport')}
                            </Button>
                          )}
                          {plugin.capabilities.includes('kb-docx-export') && (
                            <Button size="sm" variant="outline" onClick={() => setActive({ kind: 'kb' })}>
                              <FileDown className="mr-1 h-3 w-3" />
                              {t('openKb')}
                            </Button>
                          )}
                          {plugin.capabilities.includes('jira-import') && (
                            <Button size="sm" variant="outline" onClick={() => setActive({ kind: 'jira' })}>
                              <Upload className="mr-1 h-3 w-3" />
                              {t('openJira')}
                            </Button>
                          )}
                          {plugin.configFields.length > 0 && (
                            <Button size="sm" variant="outline" onClick={() => setActive({ kind: 'config', plugin })}>
                              <Settings2 className="mr-1 h-3 w-3" />
                              {t('openConfig')}
                            </Button>
                          )}
                          {plugin.capabilities.includes('webhook-test') && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => testMutation.mutate(plugin.id)}
                              disabled={testMutation.isPending}
                            >
                              <Send className="mr-1 h-3 w-3" />
                              {t('test')}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => uninstallMutation.mutate(plugin.id)}
                            disabled={uninstallMutation.isPending}
                          >
                            <Trash2 className="mr-1 h-3 w-3" />
                            {t('pluginUninstall')}
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {active?.kind === 'config' && (
        <PluginConfigDialog workspaceId={workspaceId} plugin={active.plugin} onClose={() => setActive(null)} />
      )}
      {active?.kind === 'report' && <ReportTemplatesDialog workspaceId={workspaceId} onClose={() => setActive(null)} />}
      {active?.kind === 'kb' && <KbExportDialog workspaceId={workspaceId} onClose={() => setActive(null)} />}
      {active?.kind === 'jira' && <JiraImportDialog workspaceId={workspaceId} onClose={() => setActive(null)} />}
    </>
  );
}

function errorText(e: unknown): string {
  const err = e as { response?: { data?: { message?: string | string[] } }; message?: string };
  const msg = err?.response?.data?.message;
  if (Array.isArray(msg)) return msg.join('; ');
  return msg || err?.message || 'error';
}
