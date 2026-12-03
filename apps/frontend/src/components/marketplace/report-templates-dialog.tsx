'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { marketplaceApi, type ReportTemplate } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { MarkdownLite } from '@/components/markdown-lite';
import { showToast } from '@/components/simple-toast';
import { useTranslations } from 'next-intl';
import { Download, FileText, Loader2, Play } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PluginDialog } from './plugin-dialog';

/** 报表模板库插件：选模板 → 渲染预览（Markdown）→ 导出 Word */
export function ReportTemplatesDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const t = useTranslations('marketplace');
  const c = useTranslations('common');
  const [selected, setSelected] = useState<string>('exec-digest');
  const [days, setDays] = useState('30');
  const [rendered, setRendered] = useState<{ title: string; markdown: string } | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['marketplace-report-templates', workspaceId],
    queryFn: () => marketplaceApi.reportTemplates(workspaceId).then((r) => r.data),
  });

  const templates: ReportTemplate[] = data?.templates ?? [];

  const renderMutation = useMutation({
    mutationFn: () =>
      marketplaceApi
        .renderTemplate(workspaceId, selected, selected === 'exec-digest' ? { days: Number(days) || 30 } : {})
        .then((r) => r.data),
    onSuccess: (res) => setRendered({ title: res.title, markdown: res.markdown }),
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const downloadMutation = useMutation({
    mutationFn: async () => {
      const res = await marketplaceApi.downloadTemplate(
        workspaceId,
        selected,
        selected === 'exec-digest' ? { days: Number(days) || 30 } : {},
      );
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${selected}-${new Date().toISOString().slice(0, 10)}.docx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    onSuccess: () => showToast(t('exported')),
    onError: (e: unknown) => showToast(errorText(e)),
  });

  return (
    <PluginDialog
      title={t('reportTitle')}
      description={t('reportDesc')}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {c('cancel')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadMutation.mutate()}
            disabled={downloadMutation.isPending || !rendered}
          >
            {downloadMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Download className="mr-1 h-3 w-3" />}
            {t('downloadWord')}
          </Button>
          <Button size="sm" onClick={() => renderMutation.mutate()} disabled={renderMutation.isPending}>
            {renderMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Play className="mr-1 h-3 w-3" />}
            {t('render')}
          </Button>
        </>
      }
    >
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            {templates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  setSelected(tpl.id);
                  setRendered(null);
                }}
                className={cn(
                  'rounded-lg border p-3 text-left transition-colors hover:bg-accent',
                  selected === tpl.id ? 'border-primary bg-accent/60' : '',
                )}
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <FileText className="h-3.5 w-3.5" />
                  {tpl.name}
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{tpl.description}</p>
              </button>
            ))}
          </div>

          {selected === 'exec-digest' && (
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground">{t('statWindow')}</label>
              <Input
                className="h-8 w-20 text-sm"
                value={days}
                onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))}
              />
              <span className="text-xs text-muted-foreground">{t('days')}</span>
            </div>
          )}

          {rendered ? (
            <div className="rounded-lg border bg-background p-3">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-semibold">{rendered.title}</p>
                <span className="text-[11px] text-muted-foreground">{t('previewOnly')}</span>
              </div>
              <div className="max-h-72 overflow-y-auto">
                <MarkdownLite content={rendered.markdown} />
              </div>
            </div>
          ) : (
            <p className="py-6 text-center text-xs text-muted-foreground">{t('renderHint')}</p>
          )}
        </div>
      )}
    </PluginDialog>
  );
}

function errorText(e: unknown): string {
  const err = e as { response?: { data?: { message?: string | string[] } }; message?: string };
  const msg = err?.response?.data?.message;
  if (Array.isArray(msg)) return msg.join('; ');
  return msg || err?.message || 'error';
}
