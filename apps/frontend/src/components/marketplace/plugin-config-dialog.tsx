'use client';

import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { marketplaceApi, type MarketplacePlugin, type PluginConfigField } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { useTranslations } from 'next-intl';
import { Eye, Loader2, Send, Save } from 'lucide-react';
import { PluginDialog } from './plugin-dialog';

/** 插件配置弹层：表单完全由后端声明的 configFields 驱动，新增插件无需改前端 */
export function PluginConfigDialog({
  workspaceId,
  plugin,
  onClose,
}: {
  workspaceId: string;
  plugin: MarketplacePlugin;
  onClose: () => void;
}) {
  const t = useTranslations('marketplace');
  const c = useTranslations('common');
  const queryClient = useQueryClient();
  const [form, setForm] = useState<Record<string, unknown>>({});
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['plugin-config', workspaceId, plugin.id],
    queryFn: () => marketplaceApi.getConfig(workspaceId, plugin.id).then((r) => r.data),
  });

  useEffect(() => {
    if (data?.config) setForm(data.config);
  }, [data]);

  const fields = useMemo<PluginConfigField[]>(
    () => (data?.configFields?.length ? data.configFields : plugin.configFields),
    [data, plugin.configFields],
  );

  const saveMutation = useMutation({
    mutationFn: () => marketplaceApi.updateConfig(workspaceId, plugin.id, form).then((r) => r.data),
    onSuccess: () => {
      showToast(t('configSaved'));
      queryClient.invalidateQueries({ queryKey: ['marketplace', workspaceId] });
      queryClient.invalidateQueries({ queryKey: ['plugin-config', workspaceId, plugin.id] });
    },
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const previewMutation = useMutation({
    mutationFn: () => marketplaceApi.preview(workspaceId, plugin.id).then((r) => r.data),
    onSuccess: (res) => setPreview(res),
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const testMutation = useMutation({
    mutationFn: () => marketplaceApi.test(workspaceId, plugin.id).then((r) => r.data),
    onSuccess: (res) => showToast(t('testOk', { url: res.url })),
    onError: (e: unknown) => showToast(errorText(e)),
  });

  const canTest = plugin.capabilities.includes('webhook-test');
  const canPreview = (plugin.functions ?? []).includes('preview');

  return (
    <PluginDialog
      title={plugin.name}
      description={t('configDesc')}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {c('cancel')}
          </Button>
          {canPreview && (
            <Button variant="outline" size="sm" onClick={() => previewMutation.mutate()} disabled={previewMutation.isPending || saveMutation.isPending}>
              {previewMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Eye className="mr-1 h-3 w-3" />}
              {t('preview')}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => testMutation.mutate()} disabled={!canTest || testMutation.isPending}>
            {testMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Send className="mr-1 h-3 w-3" />}
            {t('test')}
          </Button>
          <Button size="sm" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Save className="mr-1 h-3 w-3" />}
            {c('save')}
          </Button>
        </>
      }
    >
      {isLoading || !data ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <div className="space-y-3">
          {fields.map((field) => {
            const value = form[field.key];
            const secretHint = field.type === 'password' && data.secretSet?.[field.key];
            return (
              <div key={field.key} className="space-y-1">
                <label className="flex items-center gap-1 text-xs font-medium text-foreground">
                  {field.label}
                  {field.required && <span className="text-destructive">*</span>}
                </label>
                {field.type === 'select' ? (
                  <select
                    className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm"
                    value={String(value ?? field.default ?? '')}
                    onChange={(e) => setForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  >
                    {(field.options ?? []).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'textarea' ? (
                  <textarea
                    className="min-h-[80px] w-full rounded-md border border-input bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    value={String(value ?? '')}
                    placeholder={field.placeholder}
                    onChange={(e) => setForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  />
                ) : (
                  <Input
                    type={field.type === 'password' ? 'password' : 'text'}
                    className="h-8 text-sm"
                    value={String(value ?? '')}
                    placeholder={secretHint ? t('secretKeep') : field.placeholder}
                    onChange={(e) => setForm((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  />
                )}
                {field.help && <p className="text-[11px] leading-relaxed text-muted-foreground">{field.help}</p>}
              </div>
            );
          })}

          {preview && (
            <div className="rounded-lg border bg-muted/40 p-3">
              <p className="mb-1 text-xs font-medium">{t('previewResult')}</p>
              {'matched' in preview && (
                <p className="mb-1 text-[11px] text-muted-foreground">
                  {t('previewMatched')}: {String(preview.matched)}
                </p>
              )}
              {typeof preview.text === 'string' && (
                <pre className="mb-2 whitespace-pre-wrap break-words text-xs text-foreground">{preview.text as string}</pre>
              )}
              {typeof preview.body === 'string' && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-background/60 p-2 text-[11px] text-muted-foreground">
                  {preview.body as string}
                </pre>
              )}
            </div>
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
