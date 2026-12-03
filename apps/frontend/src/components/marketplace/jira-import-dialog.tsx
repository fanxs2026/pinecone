'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { marketplaceApi, featureApi, type JiraPreviewResult } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { showToast } from '@/components/simple-toast';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Loader2, TriangleAlert, Upload, XCircle } from 'lucide-react';
import { PluginDialog } from './plugin-dialog';

type RunResult = {
  status: string;
  successCount: number;
  failCount: number;
  skipped: number;
  created: { FEATURE: number; STORY: number; SUPPORT: number };
  parentLinked: number;
  parentMissed: number;
  errors: { row: number; message: string }[];
};

/** Jira 导入器插件：上传 → 预览映射 → 执行导入 */
export function JiraImportDialog({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  const t = useTranslations('marketplace');
  const c = useTranslations('common');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<JiraPreviewResult | null>(null);
  const [featureId, setFeatureId] = useState('');
  const [result, setResult] = useState<RunResult | null>(null);

  const { data: features } = useQuery({
    queryKey: ['marketplace-jira-features', workspaceId],
    queryFn: () => featureApi.list(workspaceId, { pageSize: 200 }).then((r) => r.data),
    enabled: !!preview,
  });
  const featureOptions = useMemo(() => features?.items ?? [], [features]);

  const previewMutation = useMutation({
    mutationFn: () => marketplaceApi.jiraPreview(workspaceId, file as File).then((r) => r.data),
    onSuccess: (res) => {
      setPreview(res);
      setResult(null);
    },
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      marketplaceApi
        .jiraRun(workspaceId, { jobId: preview!.jobId, defaultFeatureId: featureId || undefined })
        .then((r) => r.data),
    onSuccess: (res) => {
      setResult(res as RunResult);
      showToast(t('importDone', { count: res.successCount }));
    },
    onError: (e: unknown) => showToast(errorText(e)),
  });

  return (
    <PluginDialog
      title={t('jiraTitle')}
      description={t('jiraDesc')}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {c('close')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => previewMutation.mutate()}
            disabled={!file || previewMutation.isPending}
          >
            {previewMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Upload className="mr-1 h-3 w-3" />}
            {t('uploadPreview')}
          </Button>
          <Button
            size="sm"
            onClick={() => runMutation.mutate()}
            disabled={!preview || runMutation.isPending || !!result}
          >
            {runMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <CheckCircle2 className="mr-1 h-3 w-3" />}
            {t('runImport')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1">
          <label className="text-xs font-medium">{t('jiraFile')}</label>
          <input
            type="file"
            accept=".csv,.xlsx,.xls"
            className="w-full text-xs file:mr-3 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1.5 file:text-xs"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setResult(null);
            }}
          />
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t('jiraFileHint')}</p>
        </div>

        {preview && (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Feature" value={preview.counts.FEATURE} />
              <Stat label="Story" value={preview.counts.STORY} />
              <Stat label="Defect" value={preview.counts.SUPPORT} />
              <Stat label={t('skipped')} value={preview.counts.skipped} warn />
            </div>

            <div className="rounded-lg border bg-muted/40 p-3">
              <p className="mb-1 text-xs font-medium">{t('columnMapping')}</p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {preview.columns.recognized.map((col) => `${col.column}→${col.field}`).join(' ｜ ') || '—'}
              </p>
              {preview.columns.unknown.length > 0 && (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t('ignoredColumns')}: {preview.columns.unknown.join(', ')}
                </p>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border">
              <table className="w-full text-[11px]">
                <thead className="bg-muted/60 text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-medium">#</th>
                    <th className="px-2 py-1.5 text-left font-medium">{t('entity')}</th>
                    <th className="px-2 py-1.5 text-left font-medium">{t('titleColumn')}</th>
                    <th className="px-2 py-1.5 text-left font-medium">{t('status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.samples.map((row) => (
                    <tr key={`${row.row}-${row.title ?? ''}`} className="border-t">
                      <td className="px-2 py-1.5 text-muted-foreground">{row.row}</td>
                      <td className="px-2 py-1.5">{row.entity ?? '—'}</td>
                      <td className="max-w-[280px] truncate px-2 py-1.5">{row.title ?? row.skip ?? '—'}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">{row.status ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {!result && (
              <div className="space-y-1">
                <label className="text-xs font-medium">{t('targetFeature')}</label>
                <select
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                  value={featureId}
                  onChange={(e) => setFeatureId(e.target.value)}
                >
                  <option value="">{t('targetFeatureAuto')}</option>
                  {featureOptions.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.code ? `${f.code} · ` : ''}
                      {f.title}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-muted-foreground">{t('targetFeatureHint')}</p>
              </div>
            )}
          </>
        )}

        {result && (
          <div className="space-y-2 rounded-lg border p-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold">
              {result.status === 'FAILED' ? (
                <XCircle className="h-3.5 w-3.5 text-destructive" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 text-green-600" />
              )}
              {t('importResult', { ok: result.successCount, fail: result.failCount })}
            </p>
            <p className="text-[11px] text-muted-foreground">
              Feature {result.created.FEATURE} ｜ Story {result.created.STORY} ｜ Defect {result.created.SUPPORT} ｜{' '}
              {t('skipped')} {result.skipped} ｜ {t('parentLinked')} {result.parentLinked}
              {result.parentMissed > 0 ? ` （${t('parentMissed')} ${result.parentMissed}）` : ''}
            </p>
            {result.errors.length > 0 && (
              <div className="max-h-32 overflow-y-auto rounded bg-muted/50 p-2">
                {result.errors.map((err) => (
                  <p key={`${err.row}-${err.message}`} className="flex items-start gap-1 text-[11px] text-muted-foreground">
                    <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0 text-amber-500" />
                    行 {err.row}: {err.message}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </PluginDialog>
  );
}

function Stat({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="rounded-lg border px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={`text-base font-semibold ${warn && value > 0 ? 'text-amber-600' : ''}`}>{value}</p>
    </div>
  );
}

function errorText(e: unknown): string {
  const err = e as { response?: { data?: { message?: string | string[] } }; message?: string };
  const msg = err?.response?.data?.message;
  if (Array.isArray(msg)) return msg.join('; ');
  return msg || err?.message || 'error';
}
