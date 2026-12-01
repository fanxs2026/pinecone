'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { workflowApi } from '@/lib/api-client';

export type StatusEntityType = 'IDEA' | 'FEATURE' | 'STORY' | 'SUPPORT';

/**
 * 状态下拉的可选值（2026-11-30）。
 *
 * 之前四个详情页直接用前端常量列表渲染下拉，后端却按「工作区工作流配置」校验：
 * 工作区一旦配了自定义工作流（实测 SUPPORT 被配成 IN_PROGRESS/OPEN/DONE），
 * 下拉里的 IN_REVIEW/CLOSED 全成了非法值，选中即 400「Invalid status」——
 * 表现就是「状态改不了」。
 *
 * 这里改成以后端 /workflows/statuses 为准（未配置工作流时后端会回退内置默认集），
 * 并把「当前值」兜底补进去：配置变更后旧数据的状态可能已不在允许列表，
 * 不补会出现下拉空白（value 匹配不到 option）。
 */
export function useEntityStatusOptions(
  workspaceId: string | undefined,
  entityType: StatusEntityType,
  currentStatus: string | null | undefined,
  fallback: readonly string[],
): string[] {
  const { data } = useQuery({
    queryKey: ['entity-statuses', workspaceId, entityType],
    queryFn: () => workflowApi.statuses(workspaceId!, entityType).then((r) => r.data),
    enabled: !!workspaceId,
    staleTime: 5 * 60 * 1000,
  });

  return useMemo(() => {
    const allowed = Array.isArray(data) && data.length > 0 ? [...data] : [...fallback];
    if (currentStatus && !allowed.includes(currentStatus)) allowed.unshift(currentStatus);
    return allowed;
  }, [data, currentStatus, fallback]);
}
