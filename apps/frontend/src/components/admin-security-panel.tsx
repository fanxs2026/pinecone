'use client';

import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ShieldCheck, RefreshCw, Search, FileCheck2, Archive } from 'lucide-react';
import apiClient from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { formatDateTime } from '@/lib/date-utils';

/**
 * 平台安全策略 + 系统审计日志（仅平台管理员）
 *
 * 策略：口令强度/有效期/锁定、会话超时、MFA 强制档位、审计留存天数。
 * 审计：读 audit_logs（哈希链），可校验完整性 —— 这是等保测评现场要演示的两件事：
 * 「查得到」和「能证明没被改过」。
 */

interface Policy {
  password: {
    minLength: number;
    requireUppercase: boolean;
    requireLowercase: boolean;
    requireDigit: boolean;
    requireSymbol: boolean;
    maxAgeDays: number;
    historyCount: number;
    lockoutThreshold: number;
    lockoutMinutes: number;
  };
  session: { idleMinutes: number; absoluteHours: number };
  mfa: { policy: 'optional' | 'admins' | 'all' };
  audit: { retentionDays: number };
}

interface AuditRow {
  id: string;
  seq: number;
  at: string;
  actorEmail: string | null;
  action: string;
  category: string;
  result: string;
  ip: string | null;
  targetType: string | null;
  targetId: string | null;
}

export function AdminSecurityPanel() {
  const t = useTranslations('adminSecurity');
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Policy | null>(null);
  const [category, setCategory] = useState('');
  const [verifyResult, setVerifyResult] = useState<{ ok: boolean; checked: number; brokenAtSeq?: number } | null>(null);

  const policyQ = useQuery({
    queryKey: ['admin-security-policy'],
    queryFn: async () => (await apiClient.get('/admin/security/policy')).data as Policy,
  });

  useEffect(() => {
    if (policyQ.data && !draft) setDraft(policyQ.data);
  }, [policyQ.data, draft]);

  const saveMut = useMutation({
    mutationFn: async (p: Policy) => (await apiClient.put('/admin/security/policy', p)).data,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin-security-policy'] });
      void qc.invalidateQueries({ queryKey: ['auth-security'] });
      showToast(t('saved'));
    },
    onError: () => showToast(t('saveFailed')),
  });

  const auditQ = useQuery({
    queryKey: ['admin-audit-logs', category],
    queryFn: async () => {
      const qs = new URLSearchParams({ take: '50' });
      if (category) qs.set('category', category);
      return (await apiClient.get(`/admin/audit/logs?${qs.toString()}`)).data as {
        items: AuditRow[];
        total: number;
      };
    },
  });

  const verifyMut = useMutation({
    mutationFn: async () => (await apiClient.get('/admin/audit/verify')).data,
    onSuccess: (r: any) => setVerifyResult(r),
    onError: () => showToast(t('verifyFailed')),
  });

  const archiveMut = useMutation({
    mutationFn: async () => (await apiClient.post('/admin/audit/archive')).data,
    onSuccess: (r: any) => {
      void qc.invalidateQueries({ queryKey: ['admin-audit-logs'] });
      showToast(t('archived', { n: r?.archived ?? 0 }));
    },
    onError: () => showToast(t('archiveFailed')),
  });

  if (policyQ.isLoading || !draft) return <Skeleton className="h-64 w-full" />;

  const set = <K extends keyof Policy>(section: K, patch: Partial<Policy[K]>) =>
    setDraft({ ...draft, [section]: { ...draft[section], ...patch } });

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4" />
            {t('policyTitle')}
          </CardTitle>
          <CardDescription>{t('policySubtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* 口令 */}
          <div>
            <h4 className="mb-2 text-sm font-medium">{t('passwordSection')}</h4>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="space-y-1">
                <Label className="text-xs">{t('minLength')}</Label>
                <Input
                  type="number"
                  min={8}
                  max={64}
                  value={draft.password.minLength}
                  onChange={(e) => set('password', { minLength: Number(e.target.value) })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('maxAgeDays')}</Label>
                <Input
                  type="number"
                  min={0}
                  max={3650}
                  value={draft.password.maxAgeDays}
                  onChange={(e) => set('password', { maxAgeDays: Number(e.target.value) })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('historyCount')}</Label>
                <Input
                  type="number"
                  min={0}
                  max={24}
                  value={draft.password.historyCount}
                  onChange={(e) => set('password', { historyCount: Number(e.target.value) })}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">{t('lockout')}</Label>
                <div className="flex gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={draft.password.lockoutThreshold}
                    onChange={(e) => set('password', { lockoutThreshold: Number(e.target.value) })}
                  />
                  <Input
                    type="number"
                    min={1}
                    max={1440}
                    value={draft.password.lockoutMinutes}
                    onChange={(e) => set('password', { lockoutMinutes: Number(e.target.value) })}
                  />
                </div>
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs">
              {([
                ['requireUppercase', t('upper')],
                ['requireLowercase', t('lower')],
                ['requireDigit', t('digit')],
                ['requireSymbol', t('symbol')],
              ] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={draft.password[k]}
                    onChange={(e) => set('password', { [k]: e.target.checked } as never)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          {/* 会话 + MFA + 审计 */}
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label className="text-xs">{t('idleMinutes')}</Label>
              <Input
                type="number"
                min={5}
                max={1440}
                value={draft.session.idleMinutes}
                onChange={(e) => set('session', { idleMinutes: Number(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('absoluteHours')}</Label>
              <Input
                type="number"
                min={1}
                max={720}
                value={draft.session.absoluteHours}
                onChange={(e) => set('session', { absoluteHours: Number(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('mfaPolicy')}</Label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={draft.mfa.policy}
                onChange={(e) => set('mfa', { policy: e.target.value as never })}
              >
                <option value="optional">{t('mfaOptional')}</option>
                <option value="admins">{t('mfaAdmins')}</option>
                <option value="all">{t('mfaAll')}</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('retentionDays')}</Label>
              <Input
                type="number"
                min={30}
                max={3650}
                value={draft.audit.retentionDays}
                onChange={(e) => set('audit', { retentionDays: Number(e.target.value) })}
              />
            </div>
          </div>

          <Button size="sm" onClick={() => saveMut.mutate(draft)} disabled={saveMut.isPending}>
            {saveMut.isPending && <RefreshCw className="mr-1 h-3.5 w-3.5 animate-spin" />}
            {t('save')}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileCheck2 className="h-4 w-4" />
                {t('auditTitle')}
              </CardTitle>
              <CardDescription>{t('auditSubtitle')}</CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">{t('allCategories')}</option>
                <option value="AUTH">AUTH</option>
                <option value="ADMIN">ADMIN</option>
                <option value="DATA">DATA</option>
                <option value="SYSTEM">SYSTEM</option>
              </select>
              <Button size="sm" variant="outline" onClick={() => verifyMut.mutate()} disabled={verifyMut.isPending}>
                <Search className="mr-1 h-3.5 w-3.5" />
                {t('verifyChain')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => archiveMut.mutate()} disabled={archiveMut.isPending}>
                <Archive className="mr-1 h-3.5 w-3.5" />
                {t('archiveNow')}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {verifyResult && (
            <div
              className={
                'rounded-md p-2 text-xs ' +
                (verifyResult.ok ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700')
              }
            >
              {verifyResult.ok
                ? t('verifyOk', { n: verifyResult.checked })
                : t('verifyBroken', { seq: verifyResult.brokenAtSeq ?? '?' })}
            </div>
          )}

          {auditQ.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <div className="max-h-[420px] overflow-y-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted/80 backdrop-blur">
                  <tr className="text-left">
                    <th className="px-2 py-1.5 font-medium">#</th>
                    <th className="px-2 py-1.5 font-medium">{t('colTime')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('colActor')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('colAction')}</th>
                    <th className="px-2 py-1.5 font-medium">{t('colResult')}</th>
                    <th className="px-2 py-1.5 font-medium">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {(auditQ.data?.items ?? []).map((r) => (
                    <tr key={r.id} className="border-t">
                      <td className="px-2 py-1.5 text-muted-foreground">{r.seq}</td>
                      <td className="px-2 py-1.5 whitespace-nowrap">{formatDateTime(r.at)}</td>
                      <td className="px-2 py-1.5">{r.actorEmail ?? '—'}</td>
                      <td className="px-2 py-1.5 font-mono">{r.action}</td>
                      <td className="px-2 py-1.5">
                        <Badge variant={r.result === 'SUCCESS' ? 'secondary' : 'destructive'} className="text-[10px]">
                          {r.result}
                        </Badge>
                      </td>
                      <td className="px-2 py-1.5 text-muted-foreground">{r.ip ?? '—'}</td>
                    </tr>
                  ))}
                  {(auditQ.data?.items?.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={6} className="px-2 py-6 text-center text-muted-foreground">
                        {t('noLogs')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t('totalRows', { n: auditQ.data?.total ?? 0 })}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
