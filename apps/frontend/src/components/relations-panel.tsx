'use client';

import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { relationApi } from '@/lib/api-client';
import { getRelationLabelKey } from '@/lib/relation-utils';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { Link2, ArrowUp, Copy, ExternalLink, Plus, Search, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

type RelationEntityType = 'IDEA' | 'FEATURE' | 'STORY' | 'SUPPORT';
/** 选择器类型：ALL = 跨四类实体一起搜（用户常常只记得编码片段，不知道目标类型） */
type RelationPickerType = RelationEntityType | 'ALL';

const ENTITY_TYPES: RelationPickerType[] = ['ALL', 'IDEA', 'FEATURE', 'STORY', 'SUPPORT'];

interface RelationsPanelProps {
  workspaceId: string;
  entityType: 'IDEA' | 'FEATURE' | 'STORY' | 'SUPPORT';
  entityId: string;
  entityTitle?: string;
}

export default function RelationsPanel({ workspaceId, entityType, entityId, entityTitle }: RelationsPanelProps) {
  const queryClient = useQueryClient();
  const [showPromote, setShowPromote] = useState(false);
  const [promotePriority, setPromotePriority] = useState('P2');
  // 手动关联（2026-12-01）：此前面板只展示升级/克隆产生的关联，没有人工建链入口
  const [showAdd, setShowAdd] = useState(false);
  const [addType, setAddType] = useState<RelationPickerType>('ALL');
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const t = useTranslations('relation');
  const c = useTranslations('common');
  const entityTypeLabels: Record<string, string> = {
    IDEA: t('idea'),
    FEATURE: t('feature'),
    STORY: t('story'),
    SUPPORT: t('support'),
    ALL: t('allTypes'),
  };

  // 输入防抖：每敲一个字都打接口没必要
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => clearTimeout(timer);
  }, [keyword]);

  const { data: relations, isLoading } = useQuery({
    queryKey: ['relations', workspaceId, entityType, entityId],
    queryFn: () => relationApi.list(workspaceId, entityType, entityId).then((r) => r.data),
    enabled: !!workspaceId && !!entityId,
  });

  const { data: candidates = [], isFetching: isSearching } = useQuery({
    queryKey: ['relation-candidates', workspaceId, addType, debouncedKeyword],
    queryFn: () =>
      relationApi
        .searchCandidates(workspaceId, addType, debouncedKeyword || undefined)
        .then((r) => r.data),
    enabled: !!workspaceId && showAdd,
  });

  const invalidateRelations = () => {
    queryClient.invalidateQueries({ queryKey: ['relations', workspaceId, entityType, entityId] });
  };

  const promoteMutation = useMutation({
    mutationFn: () => relationApi.promote(workspaceId, entityId, { priority: promotePriority }),
    onSuccess: () => {
      invalidateRelations();
      setShowPromote(false);
    },
  });

  const cloneMutation = useMutation({
    mutationFn: () => relationApi.clone(workspaceId, entityId),
    onSuccess: invalidateRelations,
  });

  const addMutation = useMutation({
    // 目标类型以候选项自带的 entityType 为准（ALL 模式下混合了四种类型）
    mutationFn: (target: { id: string; entityType: string }) =>
      relationApi.create(workspaceId, {
        sourceEntityType: entityType,
        sourceEntityId: entityId,
        targetEntityType: target.entityType,
        targetEntityId: target.id,
      }),
    onSuccess: () => {
      showToast(t('relationAdded'));
      invalidateRelations();
      setShowAdd(false);
      setKeyword('');
    },
    onError: (err: any) => {
      showToast(err?.response?.status === 409 ? t('relationExists') : t('relationAddFailed'));
    },
  });

  const removeMutation = useMutation({
    mutationFn: (relationId: string) => relationApi.remove(workspaceId, relationId),
    onSuccess: () => {
      showToast(t('relationRemoved'));
      invalidateRelations();
    },
    onError: () => showToast(t('relationRemoveFailed')),
  });

  const hrefFor = (relEntityType: string, relEntityId: string) => {
    const path = relEntityType === 'IDEA' ? 'ideas' : relEntityType === 'FEATURE' ? 'features' : 'stories';
    return `/${path}/${relEntityId}`;
  };

  // 自己不能关联自己；已关联过的仍展示（点它会得到 409 提示，比静默消失更清楚）
  const selectableCandidates = candidates.filter(
    (item) => !(item.entityType === entityType && item.id === entityId),
  );

  if (isLoading) {
    return (
      <div className="space-y-3">
        {[1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-sm font-medium">{t('title')}</h3>
        </div>
        {!showAdd && (
          <Button size="sm" variant="outline" onClick={() => setShowAdd(true)}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            {t('addRelation')}
          </Button>
        )}
      </div>

      {/* 手动关联选择器 */}
      {showAdd && (
        <div className="rounded-lg border bg-card p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium">{t('addRelation')}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setShowAdd(false);
                setKeyword('');
              }}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="mb-2 flex flex-wrap gap-1">
            {ENTITY_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setAddType(type)}
                className={`rounded-md px-2 py-1 text-xs transition-colors ${
                  addType === type
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:bg-accent'
                }`}
              >
                {entityTypeLabels[type]}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={t('searchPlaceholder')}
              className="h-8 w-full rounded-md border border-input bg-transparent pl-7 pr-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              autoFocus
            />
          </div>

          <div className="mt-2 max-h-56 overflow-y-auto">
            {isSearching && selectableCandidates.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted-foreground">{c('loading')}</p>
            ) : selectableCandidates.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted-foreground">{t('noCandidates')}</p>
            ) : (
              selectableCandidates.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => addMutation.mutate({ id: item.id, entityType: item.entityType })}
                  disabled={addMutation.isPending}
                  className="group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60 disabled:opacity-50"
                >
                  <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                    {entityTypeLabels[item.entityType] || item.entityType}
                  </span>
                  {item.code && (
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.code}</span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-xs">{item.title}</span>
                  <Plus className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Promote / Clone actions */}
      {entityType === 'IDEA' && (
        <div className="rounded-lg border bg-card p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ArrowUp className="h-4 w-4 text-green-600" />
              <span className="text-sm font-medium">{t('promoteIdeaToFeature')}</span>
            </div>
            {!showPromote ? (
              <Button size="sm" onClick={() => setShowPromote(true)}>
                {t('promote')}
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                <select
                  className="flex h-8 rounded-md border border-input bg-transparent px-2 text-sm"
                  value={promotePriority}
                  onChange={(e) => setPromotePriority(e.target.value)}
                >
                  <option value="P0">{t('priorityP0')}</option>
                  <option value="P1">{t('priorityP1')}</option>
                  <option value="P2">{t('priorityP2')}</option>
                  <option value="P3">{t('priorityP3')}</option>
                </select>
                <Button
                  size="sm"
                  onClick={() => promoteMutation.mutate()}
                  disabled={promoteMutation.isPending}
                >
                  {promoteMutation.isPending ? t('promoting') : t('confirmPromote')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setShowPromote(false)}>
                  {c('cancel')}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {entityType === 'FEATURE' && (
        <div className="rounded-lg border bg-card p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Copy className="h-4 w-4 text-blue-600" />
              <span className="text-sm font-medium">{t('cloneToStory')}</span>
            </div>
            <Button
              size="sm"
              onClick={() => cloneMutation.mutate()}
              disabled={cloneMutation.isPending}
            >
              {cloneMutation.isPending ? t('cloning') : t('clone')}
            </Button>
          </div>
        </div>
      )}

      {/* Relations list */}
      <div className="space-y-2">
        {!relations || relations.length === 0 ? (
          <Card>
            <div className="flex flex-col items-center gap-2 py-6 text-muted-foreground">
              <Link2 className="h-6 w-6" />
              <p className="text-sm">{t('empty')}</p>
            </div>
          </Card>
        ) : (
          relations.map((rel) => (
            <Card key={rel.id} className="group relative">
              <a
                href={hrefFor(rel.relatedEntityType, rel.relatedEntityId)}
                className="flex items-center gap-3 p-3 pr-10 transition-colors hover:bg-accent/50"
              >
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {entityTypeLabels[rel.relatedEntityType] || rel.relatedEntityType}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t(getRelationLabelKey(rel.relationType, rel.direction))}
                    </span>
                  </div>
                  <p className="mt-1 text-sm font-medium">
                    {rel.relatedCode && (
                      <span className="mr-1.5 font-mono text-xs text-muted-foreground">{rel.relatedCode}</span>
                    )}
                    {rel.relatedTitle || t('untitled')}
                  </p>
                </div>
                <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100" />
              </a>
              {/* 只有手动关联可解链：升级/克隆关系是追溯链（后端同样禁止删除） */}
              {rel.relationType === 'RELATED' && (
                <button
                  type="button"
                  title={t('removeRelation')}
                  onClick={() => removeMutation.mutate(rel.id)}
                  disabled={removeMutation.isPending}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 transition-colors hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
