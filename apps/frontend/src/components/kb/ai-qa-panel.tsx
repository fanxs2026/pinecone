'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { aiApi, aiConfigApi, type KbAskResult } from '@/lib/api-client';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Sparkles, ChevronDown, ChevronRight, FileText, Settings2 } from 'lucide-react';
import { MarkdownLite } from '@/components/markdown-lite';

/**
 * 知识库 AI 问答面板。
 * 折叠式：输入问题 → POST /workspaces/:wsId/ai/kb-ask → 展示答案 + 引用来源。
 * 2026-12-01：AI 改为工作区级 BYO Endpoint。工作区未配置 key 时后端降级返回相关页面
 * （source=no-key，仍可当高级搜索用），面板顶部同时给出「去配置」入口。
 */
export function AiQaPanel({
  workspaceId,
  spaceId,
  onSelectPage,
}: {
  workspaceId: string;
  spaceId: string;
  onSelectPage?: (pageId: string) => void;
}) {
  const router = useRouter();
  const t = useTranslations('kbAi');
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<KbAskResult | null>(null);

  // 展开时才查配置，避免知识库首页一堆无用请求
  const { data: aiConfig } = useQuery({
    queryKey: ['ai-config', workspaceId],
    queryFn: () => aiConfigApi.get(workspaceId).then((r) => r.data),
    enabled: !!workspaceId && open,
    staleTime: 60_000,
    retry: false,
  });
  const notConfigured = !!aiConfig && !aiConfig.configured;

  const askMutation = useMutation({
    mutationFn: (q: string) => aiApi.kbAsk(workspaceId, q).then((r) => r.data),
    onSuccess: (d) => setResult(d),
  });

  const submit = () => {
    const q = question.trim();
    if (!q || askMutation.isPending) return;
    setResult(null);
    askMutation.mutate(q);
  };

  const openPage = (pageId: string) => {
    if (onSelectPage) {
      onSelectPage(pageId);
    } else {
      router.push(`/kb/${spaceId}/${pageId}`);
    }
  };

  return (
    <div className="overflow-hidden rounded-md border">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-sm font-medium hover:bg-muted/50"
      >
        <span className="flex items-center gap-2">
          {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          {t('title')}
        </span>
        <span className="text-xs font-normal text-muted-foreground">{t('hint')}</span>
      </button>

      {open && (
        <div className="space-y-3 border-t p-3">
          {notConfigured && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {t('notConfigured')}
                <a
                  href="/settings?tab=ai"
                  className="ml-1 inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-amber-900"
                >
                  <Settings2 className="h-3 w-3" />
                  {t('goConfigure')}
                </a>
              </span>
            </div>
          )}
          <div className="flex gap-2">
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
              placeholder={t('placeholder')}
              className="h-8 text-sm"
            />
            <Button size="sm" className="h-8 shrink-0" disabled={!question.trim() || askMutation.isPending} onClick={submit}>
              {askMutation.isPending ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1 h-3.5 w-3.5" />}
              {t('ask')}
            </Button>
          </div>

          {askMutation.isError && (
            <p className="text-xs text-destructive">{t('error')}</p>
          )}

          {result && (
            <div className="space-y-2 text-sm">
              {/* LLM 回答常带 markdown（标题/表格/列表），按 markdown 渲染，纯文本也能正常显示 */}
              <div className="rounded-md bg-muted/40 p-3">
                <MarkdownLite content={result.answer} />
              </div>
              {result.sources.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">{t('sources')}</p>
                  {result.sources.map((s) => (
                    <button
                      key={s.pageId}
                      type="button"
                      onClick={() => openPage(s.pageId)}
                      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted/50"
                    >
                      <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium">{s.title}</span>
                        {s.excerpt && <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">{s.excerpt}</span>}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
