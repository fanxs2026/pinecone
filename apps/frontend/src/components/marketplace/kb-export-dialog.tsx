'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { marketplaceApi, type KbExportSpace } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { useTranslations } from 'next-intl';
import { Download, FileDown, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { PluginDialog } from './plugin-dialog';

/** 知识库 DOCX 导出插件：选空间 → 选项 → 下载 Word */
export function KbExportDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const t = useTranslations('marketplace');
  const c = useTranslations('common');
  const [spaceId, setSpaceId] = useState<string>('');
  const [includeContent, setIncludeContent] = useState(true);
  const [includeArchived, setIncludeArchived] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['marketplace-kb-spaces', workspaceId],
    queryFn: () => marketplaceApi.kbSpaces(workspaceId).then((r) => r.data),
  });

  const spaces: KbExportSpace[] = data?.spaces ?? [];
  const current = spaces.find((s) => s.id === spaceId) ?? spaces[0];

  const downloadMutation = useMutation({
    mutationFn: async () => {
      if (!current) throw new Error(t('noSpace'));
      const res = await marketplaceApi.exportKb(workspaceId, {
        spaceId: current.id,
        includeContent,
        includeArchived,
      });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${current.name}-${new Date().toISOString().slice(0, 10)}.docx`;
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
      title={t('kbTitle')}
      description={t('kbDesc')}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {c('cancel')}
          </Button>
          <Button size="sm" onClick={() => downloadMutation.mutate()} disabled={downloadMutation.isPending || !current}>
            {downloadMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Download className="mr-1 h-3 w-3" />}
            {t('downloadWord')}
          </Button>
        </>
      }
    >
      {isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : spaces.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">{t('noSpace')}</p>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1">
            {spaces.map((space) => (
              <button
                key={space.id}
                type="button"
                onClick={() => setSpaceId(space.id)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent',
                  current?.id === space.id ? 'border-primary bg-accent/60' : '',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate text-xs font-medium">{space.name}</span>
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">{t('pageCount', { count: space.pageCount })}</span>
              </button>
            ))}
          </div>

          <div className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={includeContent}
                onChange={(e) => setIncludeContent(e.target.checked)}
              />
              {t('includeContent')}
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              {t('includeArchived')}
            </label>
            <p className="pt-1 text-[11px] leading-relaxed text-muted-foreground">{t('kbHint')}</p>
          </div>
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
