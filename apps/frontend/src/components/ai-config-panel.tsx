'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { aiConfigApi, type AiConfigView } from '@/lib/api-client';
import { showToast } from '@/components/simple-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useTranslations } from 'next-intl';
import { Sparkles, Save, Plug, Loader2, KeyRound, Trash2 } from 'lucide-react';
import { AiBuildPanel } from '@/components/ai-build-panel';

/**
 * 设置页「AI 服务」页签（2026-12-01）
 *
 * 工作区级 BYO Endpoint：个人用户填自己的 OpenAI 兼容服务（DeepSeek / Kimi / 智谱 / 本地 Ollama 等）。
 * - API Key 加密落库、接口只返回掩码，留空表示不修改
 * - 未配置时所有 AI 入口自动降级（知识库问答退回检索结果、其余走模板），不报错
 * - 仅工作区 ADMIN 可保存（后端 Roles('ADMIN') 兜底）
 */
export function AiConfigPanel({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations('aiConfig');
  const c = useTranslations('common');
  const queryClient = useQueryClient();

  const [form, setForm] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [clearKey, setClearKey] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const { data: config, isLoading } = useQuery({
    queryKey: ['ai-config', workspaceId],
    queryFn: async () => {
      try {
        const { data } = await aiConfigApi.get(workspaceId);
        if (!loaded) {
          setForm({ baseUrl: data.baseUrl ?? '', model: data.model ?? '', apiKey: '' });
          setLoaded(true);
        }
        return data;
      } catch (e: any) {
        if (e?.response?.status === 403) setForbidden(true);
        throw e;
      }
    },
    enabled: !!workspaceId,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['ai-config', workspaceId] });
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      aiConfigApi.save(workspaceId, {
        baseUrl: form.baseUrl.trim() || undefined,
        model: form.model.trim() || undefined,
        apiKey: form.apiKey.trim() || undefined,
        clearApiKey: clearKey || undefined,
      }),
    onSuccess: (res) => {
      invalidate();
      setForm((f) => ({ ...f, apiKey: '' }));
      setClearKey(false);
      setTestResult(null);
      showToast(t('saved'));
      // 保存后同步回填（后端可能归一化了 baseUrl）
      const view = res.data as AiConfigView;
      setForm((f) => ({ ...f, baseUrl: view.baseUrl, model: view.model }));
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.message;
      if (err?.response?.status === 403) {
        setForbidden(true);
        showToast(t('adminOnly'));
        return;
      }
      showToast(Array.isArray(msg) ? msg.join('; ') : msg || t('saveFailed'));
    },
  });

  const testMutation = useMutation({
    mutationFn: () =>
      aiConfigApi.test(workspaceId, {
        baseUrl: form.baseUrl.trim() || undefined,
        model: form.model.trim() || undefined,
        apiKey: form.apiKey.trim() || undefined,
      }),
    onSuccess: (res) => setTestResult(res.data),
    onError: () => setTestResult({ ok: false, message: t('testFailed') }),
  });

  if (isLoading) {
    return <Skeleton className="h-64 w-full rounded-lg" />;
  }

  const statusBadge = (() => {
    if (!config?.configured) {
      return <Badge variant="secondary">{t('statusNone')}</Badge>;
    }
    if (config.source === 'db') {
      return <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">{t('statusWorkspace')}</Badge>;
    }
    return <Badge variant="outline">{t('statusEnv')}</Badge>;
  })();

  return (
    <div className="space-y-4">
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4 text-primary" />
          {t('title')}
          {statusBadge}
        </CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {forbidden && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t('adminOnly')}
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="ai-base-url">{t('baseUrl')}</Label>
          <Input
            id="ai-base-url"
            value={form.baseUrl}
            onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
            placeholder={t('baseUrlPlaceholder')}
            disabled={forbidden}
          />
          <p className="text-xs text-muted-foreground">{t('baseUrlHint')}</p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ai-model">{t('model')}</Label>
          <Input
            id="ai-model"
            value={form.model}
            onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
            placeholder={t('modelPlaceholder')}
            disabled={forbidden}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="ai-key" className="flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5" />
            {t('apiKey')}
            {config?.hasKey && (
              <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">
                {config.apiKeyMasked}
              </span>
            )}
          </Label>
          <Input
            id="ai-key"
            type="password"
            autoComplete="off"
            value={form.apiKey}
            onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
            placeholder={config?.hasKey ? t('apiKeyKeep') : t('apiKeyPlaceholder')}
            disabled={forbidden || clearKey}
          />
          {config?.hasKey && (
            <button
              type="button"
              onClick={() => setClearKey((v) => !v)}
              className={`flex items-center gap-1 text-xs transition-colors ${
                clearKey ? 'text-destructive' : 'text-muted-foreground hover:text-destructive'
              }`}
            >
              <Trash2 className="h-3 w-3" />
              {clearKey ? t('clearKeyPending') : t('clearKey')}
            </button>
          )}
        </div>

        {testResult && (
          <div
            className={`rounded-md px-3 py-2 text-xs ${
              testResult.ok
                ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                : 'border border-destructive/30 bg-destructive/5 text-destructive'
            }`}
          >
            {testResult.message}
          </div>
        )}

        <div className="flex items-center gap-2 pt-1">
          <Button
            size="sm"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending || forbidden}
          >
            {saveMutation.isPending ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="mr-1.5 h-3.5 w-3.5" />
            )}
            {c('save')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => testMutation.mutate()}
            disabled={testMutation.isPending || forbidden}
          >
            {testMutation.isPending ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plug className="mr-1.5 h-3.5 w-3.5" />
            )}
            {t('test')}
          </Button>
        </div>

        <p className="border-t pt-3 text-xs text-muted-foreground">{t('privacyNote')}</p>
      </CardContent>
    </Card>

    {/* AI Build：预览 → 确认 → 执行（决策 3） */}
    <AiBuildPanel workspaceId={workspaceId} />
    </div>
  );
}
