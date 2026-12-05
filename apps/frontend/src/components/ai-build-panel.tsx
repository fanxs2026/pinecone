'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { aiApi, type AiBuildExecuteResult, type AiBuildPreview } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle, CheckCircle2, Loader2, Play, Sparkles, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { showToast } from '@/components/simple-toast';

interface AiBuildPanelProps {
  workspaceId: string;
}

/**
 * AI Build：预览 → 确认 → 执行（2026-12-05，决策 3）。
 *
 * 预览只生成计划不落库；执行携带签名凭据（5 分钟、一次性、绑定工作区与用户）。
 * 这样即使模型幻觉，也不会出现"一次改坏几十条"。
 */
export function AiBuildPanel({ workspaceId }: AiBuildPanelProps) {
  const t = useTranslations('aiBuild');
  const [instruction, setInstruction] = useState('');
  const [preview, setPreview] = useState<AiBuildPreview | null>(null);
  const [result, setResult] = useState<AiBuildExecuteResult | null>(null);

  const previewMutation = useMutation({
    mutationFn: () =>
      aiApi.buildPreview(workspaceId, instruction.trim()).then((r) => r.data),
    onSuccess: (data) => {
      setPreview(data);
      setResult(null);
      if (data.source !== 'llm') showToast(data.message || t('noPlan'));
    },
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(Array.isArray(msg) ? msg[0] : msg || t('failed'));
    },
  });

  const executeMutation = useMutation({
    mutationFn: () =>
      aiApi.buildExecute(workspaceId, preview!.previewToken!).then((r) => r.data),
    onSuccess: (data) => {
      setResult(data);
      setPreview(null);
      showToast(t('executed', { ok: data.summary.succeeded, fail: data.summary.failed }));
    },
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(Array.isArray(msg) ? msg[0] : msg || t('failed'));
    },
  });

  const actionLabel = (a: NonNullable<AiBuildPreview['actions']>[number]) => {
    if (a.op === 'create_story') return `${t('opCreate')}：${a.title ?? ''}`;
    return `${t('opUpdate')}：${a.entityCode ?? ''} → ${a.status ?? ''}`;
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/60 p-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-medium">{t('title')}</h3>
      </div>
      <p className="text-xs text-muted-foreground">{t('desc')}</p>

      <div className="flex gap-2">
        <Input
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={t('placeholder')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && instruction.trim() && !previewMutation.isPending) {
              previewMutation.mutate();
            }
          }}
        />
        <Button
          disabled={!instruction.trim() || previewMutation.isPending}
          onClick={() => previewMutation.mutate()}
        >
          {previewMutation.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Sparkles className="mr-1 h-4 w-4" />
          )}
          {t('preview')}
        </Button>
      </div>

      {preview && (
        <div className="space-y-2">
          {preview.message && (
            <p className="text-xs text-muted-foreground">{preview.message}</p>
          )}
          {preview.warnings.length > 0 && (
            <div className="rounded-md border border-amber-200 bg-amber-50/60 p-2">
              {preview.warnings.map((w, i) => (
                <p key={i} className="flex items-start gap-1 text-[11px] text-amber-800">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  {w}
                </p>
              ))}
            </div>
          )}

          {preview.actions.length > 0 && (
            <div className="space-y-1.5">
              {preview.actions.map((a, i) => (
                <div
                  key={i}
                  className="flex items-center gap-2 rounded-md border border-border/60 px-2 py-1.5 text-xs"
                >
                  <Badge variant="outline" className="text-[10px]">
                    {a.op}
                  </Badge>
                  <span className="flex-1 truncate">{actionLabel(a)}</span>
                </div>
              ))}
              <div className="flex items-center gap-2 pt-1">
                <Button
                  size="sm"
                  disabled={executeMutation.isPending || !preview.previewToken}
                  onClick={() => executeMutation.mutate()}
                >
                  {executeMutation.isPending ? (
                    <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="mr-1 h-4 w-4" />
                  )}
                  {t('confirm')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                  {t('cancel')}
                </Button>
                <span className="ml-auto text-[11px] text-muted-foreground">{t('expiry')}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {result && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium">
            {t('summary', { ok: result.summary.succeeded, fail: result.summary.failed })}
          </p>
          {result.results.map((r) => (
            <div key={r.index} className="flex items-start gap-1.5 text-xs">
              {r.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
              )}
              <span className={r.ok ? '' : 'text-destructive'}>{r.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
