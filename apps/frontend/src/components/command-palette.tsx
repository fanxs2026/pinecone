'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  aiApi,
  queryApi,
  searchApi,
  SearchResultItem,
  type AiAskResult,
} from '@/lib/api-client';
import { Input } from '@/components/ui/input';
import { Search, Loader2, CornerDownLeft, Sparkles, ArrowLeft, Filter } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { showToast } from '@/components/simple-toast';

interface CommandPaletteProps {
  workspaceId: string | null;
}

const typeToPath: Record<string, string> = {
  STORY: '/stories',
  IDEA: '/ideas',
  FEATURE: '/features',
  SUPPORT: '/supports',
};

/** 检测输入是否用了 DSL 语法（任意已知字段 + 冒号） */
const DSL_RE = /(^|\s)(is|type|status|assignee|overdue|priority|severity|due|updated|limit|sort):/i;

interface DisplayItem {
  entityType: string;
  id: string;
  code?: string | null;
  title: string;
  status?: string;
  dueDate?: string | null;
  assigneeName?: string | null;
}

export function CommandPalette({ workspaceId }: CommandPaletteProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const [answer, setAnswer] = useState<AiAskResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useTranslations('commandPalette');

  const isDsl = DSL_RE.test(q);

  const close = () => {
    setOpen(false);
    setAnswer(null);
  };

  // Cmd+K / Ctrl+K 开关
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
        setAnswer(null);
      }
      if (e.key === 'Escape') {
        setOpen(false);
        setAnswer(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 打开时聚焦
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 50);
      setQ('');
      setActiveIdx(0);
      setAnswer(null);
    }
  }, [open]);

  // 关键词搜索（DSL 模式不跑，避免双请求）
  const { data, isFetching } = useQuery({
    queryKey: ['global-search', workspaceId, q],
    queryFn: () => searchApi.global(workspaceId!, q).then((r) => r.data),
    enabled: !!workspaceId && open && q.trim().length >= 1 && !answer && !isDsl,
  });

  // 结构化查询（DSL）
  const { data: queryData, isFetching: isQuerying } = useQuery({
    queryKey: ['entity-query', workspaceId, q],
    queryFn: () => queryApi.run(workspaceId!, q.trim()).then((r) => r.data),
    enabled: !!workspaceId && open && isDsl && !answer,
  });

  // 统一问答
  const askMutation = useMutation({
    mutationFn: () => aiApi.ask(workspaceId!, q.trim()).then((r) => r.data),
    onSuccess: (d) => setAnswer(d),
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(Array.isArray(msg) ? msg[0] : msg || t('answerEmpty'));
    },
  });

  const displayItems: DisplayItem[] = isDsl
    ? (queryData?.items ?? []).map((i) => ({
        entityType: i.entityType,
        id: i.id,
        code: i.code,
        title: i.title,
        status: i.status,
        dueDate: i.dueDate,
        assigneeName: i.assigneeName,
      }))
    : (data?.results ?? []).map((r: SearchResultItem) => ({
        entityType: r.entityType,
        id: r.id,
        code: r.code,
        title: r.title,
        status: r.status,
      }));

  const go = (r: DisplayItem) => {
    close();
    setQ('');
    router.push(`${typeToPath[r.entityType]}/${r.id}`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (answer) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, displayItems.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (displayItems[activeIdx]) go(displayItems[activeIdx]);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[15vh]"
      onClick={close}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b px-3">
          {answer ? (
            <button
              type="button"
              onClick={() => setAnswer(null)}
              className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t('backToSearch')}
            </button>
          ) : isDsl ? (
            <Filter className="h-4 w-4 text-muted-foreground" />
          ) : (
            <Search className="h-4 w-4 text-muted-foreground" />
          )}
          <Input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActiveIdx(0);
              if (answer) setAnswer(null);
            }}
            onKeyDown={onKeyDown}
            placeholder={t('placeholder')}
            className="border-0 shadow-none focus-visible:ring-0"
          />
          {(isFetching || isQuerying || askMutation.isPending) && (
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          )}
        </div>

        <div className="max-h-80 overflow-y-auto p-1.5">
          {answer ? (
            <div className="space-y-3 px-2 py-2">
              <p className="whitespace-pre-wrap text-sm leading-6">{answer.answer}</p>

              {answer.mode === 'query' && answer.filterSummary && (
                <div className="rounded-md bg-muted/40 px-2 py-1.5 text-[11px] text-muted-foreground">
                  {t('understood')} {answer.filterSummary}
                </div>
              )}

              {answer.warnings && answer.warnings.length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50/60 px-2 py-1.5">
                  {answer.warnings.map((w, i) => (
                    <p key={i} className="text-[11px] text-amber-800">
                      {w}
                    </p>
                  ))}
                </div>
              )}

              {answer.entities.length > 0 &&
                (answer.mode === 'query' ? (
                  <div className="space-y-0.5">
                    {answer.entities.map((e) => (
                      <button
                        key={e.id}
                        onClick={() => {
                          close();
                          router.push(`${typeToPath[e.entityType]}/${e.id}`);
                        }}
                        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                      >
                        <span className="w-10 shrink-0 text-[10px] text-muted-foreground">
                          {t(`type_${e.entityType.toLowerCase()}`)}
                        </span>
                        {e.code && (
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            {e.code}
                          </span>
                        )}
                        <span className="flex-1 truncate">{e.title}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {e.status}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div>
                    <p className="mb-1 text-[11px] font-medium text-muted-foreground">
                      {t('entityRefs')}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {answer.entities.map((e) => (
                        <button
                          key={e.id}
                          onClick={() => {
                            close();
                            router.push(`${typeToPath[e.entityType]}/${e.id}`);
                          }}
                          className="rounded border px-1.5 py-0.5 text-[11px] hover:bg-muted"
                          title={e.title}
                        >
                          {e.code ?? e.title}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}

              {answer.kb.length > 0 && (
                <div>
                  <p className="mb-1 text-[11px] font-medium text-muted-foreground">
                    {t('kbRefs')}
                  </p>
                  <div className="space-y-0.5">
                    {answer.kb.map((p) => (
                      <div key={p.pageId} className="truncate text-[11px] text-muted-foreground">
                        《{p.title}》
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {answer.source === 'no-key' && (
                <p className="text-[11px] text-amber-700">{t('answerUnconfigured')}</p>
              )}
            </div>
          ) : q.trim().length < 1 ? (
            <div className="px-3 py-6 text-center">
              <p className="text-xs text-muted-foreground">{t('hint')}</p>
              <p className="mt-2 text-[11px] text-muted-foreground">{t('dslHint')}</p>
            </div>
          ) : isDsl ? (
            <>
              {(queryData?.parseErrors?.length ?? 0) > 0 && (
                <div className="mb-1 rounded-md border border-amber-200 bg-amber-50/60 px-2 py-1.5">
                  {queryData!.parseErrors.map((e, i) => (
                    <p key={i} className="text-[11px] text-amber-800">
                      {e}
                    </p>
                  ))}
                </div>
              )}

              {(queryData?.warnings?.length ?? 0) > 0 && (
                <div className="mb-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1.5">
                  {queryData!.warnings.map((w, i) => (
                    <p key={i} className="text-[11px] text-muted-foreground">
                      {w}
                    </p>
                  ))}
                </div>
              )}

              {isQuerying && displayItems.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {t('searching')}
                </p>
              ) : displayItems.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {t('dslEmpty')}
                </p>
              ) : (
                <>
                  <p className="px-3 py-1 text-[11px] text-muted-foreground">
                    {t('dslTotal', { total: queryData?.total ?? displayItems.length })}
                  </p>
                  {displayItems.map((r, i) => (
                    <button
                      key={`${r.entityType}-${r.id}`}
                      onMouseEnter={() => setActiveIdx(i)}
                      onClick={() => go(r)}
                      className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${
                        i === activeIdx ? 'bg-blue-50' : ''
                      }`}
                    >
                      <span className="w-12 shrink-0 text-[11px] font-medium text-muted-foreground">
                        {t(`type_${r.entityType.toLowerCase()}`)}
                      </span>
                      {r.code && (
                        <span className="shrink-0 text-xs text-muted-foreground">{r.code}</span>
                      )}
                      <span className="flex-1 truncate">{r.title}</span>
                      {r.dueDate && (
                        <span className="shrink-0 text-[11px] text-amber-700">{r.dueDate}</span>
                      )}
                      {r.assigneeName && (
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {r.assigneeName}
                        </span>
                      )}
                    </button>
                  ))}
                </>
              )}
            </>
          ) : (
            <>
              {isFetching && displayItems.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {t('searching')}
                </p>
              ) : displayItems.length === 0 ? (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t('empty')}</p>
              ) : (
                displayItems.map((r, i) => (
                  <button
                    key={`${r.entityType}-${r.id}`}
                    onMouseEnter={() => setActiveIdx(i)}
                    onClick={() => go(r)}
                    className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${
                      i === activeIdx ? 'bg-blue-50' : ''
                    }`}
                  >
                    <span className="w-12 shrink-0 text-[11px] font-medium text-muted-foreground">
                      {t(`type_${r.entityType.toLowerCase()}`)}
                    </span>
                    {r.code && (
                      <span className="shrink-0 text-xs text-muted-foreground">{r.code}</span>
                    )}
                    <span className="flex-1 truncate">{r.title}</span>
                    {i === activeIdx && (
                      <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground" />
                    )}
                  </button>
                ))
              )}

              {q.trim().length >= 2 && (
                <button
                  onClick={() => askMutation.mutate()}
                  disabled={askMutation.isPending}
                  className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-60"
                >
                  {askMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                  <span className="flex-1 truncate">
                    {askMutation.isPending ? t('asking') : `${t('askAi')}：${q}`}
                  </span>
                </button>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-3 border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          <span>
            <kbd className="rounded border bg-muted px-1">↑↓</kbd> {t('navigate')}
          </span>
          <span>
            <kbd className="rounded border bg-muted px-1">Enter</kbd> {t('open')}
          </span>
          <span>
            <kbd className="rounded border bg-muted px-1">Esc</kbd> {t('close')}
          </span>
        </div>
      </div>
    </div>
  );
}
