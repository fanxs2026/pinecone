'use client';

import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { QRCodeSVG } from 'qrcode.react';
import { ShieldCheck, ShieldOff, KeyRound, MonitorSmartphone, RefreshCw, Copy, Lock } from 'lucide-react';
import { authApi } from '@/lib/auth-api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/components/simple-toast';
import { formatDateTime } from '@/lib/date-utils';

/**
 * 安全设置页签（三级等保 8.1.4）
 *
 * 三块内容按"用户能自己做什么"组织：
 * 1. 双因子：未绑定 → 扫码/手输密钥 + 验证码确认；已绑定 → 恢复码余量 + 关闭（需密码+动态码）
 * 2. 修改口令：受平台策略约束，成功后把其它会话踢下线
 * 3. 会话：当前登录设备列表，可一键踢掉其它会话
 * 平台管理员额外看到「安全策略」与「审计日志」两块（下方独立组件）。
 */

function CopyLine({ value }: { value: string }) {
  const t = useTranslations('security');
  return (
    <div className="flex items-start gap-2 rounded-md bg-muted/60 p-2 font-mono text-xs break-all">
      <span className="flex-1">{value}</span>
      <button
        type="button"
        className="shrink-0 text-muted-foreground hover:text-foreground"
        title={t('copy')}
        onClick={() => {
          void navigator.clipboard?.writeText(value);
          showToast(t('copied'));
        }}
      >
        <Copy className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function SecurityPanel() {
  const t = useTranslations('security');
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['auth-security'],
    queryFn: () => authApi.security(),
  });

  // ── 双因子 ──
  const [enroll, setEnroll] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [enrollCode, setEnrollCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [showDisable, setShowDisable] = useState(false);

  // ── 改密 ──
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');

  const setupMut = useMutation({
    mutationFn: () => authApi.mfaSetup(),
    onSuccess: (r) => setEnroll(r),
    onError: () => showToast(t('mfaSetupFailed')),
  });

  const enableMut = useMutation({
    mutationFn: () => authApi.mfaEnable(enrollCode.trim()),
    onSuccess: (r) => {
      setRecoveryCodes(r.recoveryCodes);
      setEnroll(null);
      setEnrollCode('');
      void refetch();
      showToast(t('mfaEnabled'));
    },
    onError: (e: any) => {
      const issues = e?.response?.data?.message;
      showToast(typeof issues === 'string' ? issues : t('mfaCodeInvalid'));
    },
  });

  const disableMut = useMutation({
    mutationFn: () => authApi.mfaDisable(disablePassword, disableCode.trim()),
    onSuccess: () => {
      setShowDisable(false);
      setDisableCode('');
      setDisablePassword('');
      void refetch();
      showToast(t('mfaDisabled'));
    },
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(typeof msg === 'string' ? msg : t('mfaCodeInvalid'));
    },
  });

  const regenMut = useMutation({
    mutationFn: () => authApi.mfaRegenerateRecovery(enrollCode.trim()),
    onSuccess: (r) => {
      setRecoveryCodes(r.recoveryCodes);
      void refetch();
      showToast(t('recoveryRegenerated'));
    },
    onError: () => showToast(t('mfaCodeInvalid')),
  });

  // ── 改密 ──
  const pwdMut = useMutation({
    mutationFn: () =>
      authApi.changePassword({ currentPassword: curPwd, newPassword: newPwd }),
    onSuccess: (r) => {
      setCurPwd('');
      setNewPwd('');
      setConfirmPwd('');
      void refetch();
      showToast(t('passwordChanged', { n: r.revokedSessions }));
    },
    onError: (e: any) => {
      const body = e?.response?.data;
      // 后端返回 issues code 列表，前端翻译成可读文案
      if (body?.issues?.length) {
        const map: Record<string, string> = {
          TOO_SHORT: t('issueTooShort', { n: data?.policy.password.minLength ?? 12 }),
          NEED_UPPERCASE: t('issueUppercase'),
          NEED_LOWERCASE: t('issueLowercase'),
          NEED_DIGIT: t('issueDigit'),
          NEED_SYMBOL: t('issueSymbol'),
          CONTAINS_IDENTITY: t('issueIdentity'),
          REUSED_RECENT: t('issueReused'),
          TOO_LONG: t('issueTooLong'),
        };
        showToast(body.issues.map((i: string) => map[i] ?? i).join('；'));
      } else {
        showToast(typeof body?.message === 'string' ? body.message : t('passwordChangeFailed'));
      }
    },
  });

  const revokeMut = useMutation({
    mutationFn: () => authApi.revokeOtherSessions(),
    onSuccess: (r) => {
      void refetch();
      showToast(t('sessionsRevoked', { n: r.revoked }));
    },
  });

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (!data) return null;

  const minLen = data.policy.password.minLength;

  return (
    <div className="space-y-4">
      {/* ── 双因子 ── */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                {data.mfa.enabled ? (
                  <ShieldCheck className="h-4 w-4 text-green-600" />
                ) : (
                  <ShieldOff className="h-4 w-4 text-muted-foreground" />
                )}
                {t('mfaTitle')}
              </CardTitle>
              <CardDescription>{t('mfaSubtitle')}</CardDescription>
            </div>
            <Badge variant={data.mfa.enabled ? 'default' : 'outline'}>
              {data.mfa.enabled ? t('enabled') : t('disabled')}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.policy.mfa.policy !== 'optional' && !data.mfa.enabled && (
            <div className="rounded-md bg-amber-50 p-2 text-xs text-amber-700">
              {t('mfaRequiredByPolicy')}
            </div>
          )}

          {/* 启用流程：显示密钥 → 验证码确认 */}
          {enroll ? (
            <div className="space-y-3">
              <div className="flex flex-col items-center gap-2">
                {/* 二维码必须白底黑码：暗色主题下反色的码绝大多数 App 扫不出来 */}
                <div className="rounded-md bg-white p-3">
                  <QRCodeSVG value={enroll.otpauthUrl} size={168} level="M" bgColor="#ffffff" fgColor="#000000" />
                </div>
                <p className="text-center text-sm text-muted-foreground">{t('mfaScanHint')}</p>
              </div>
              <div>
                <Label className="text-xs">{t('mfaManualKey')}</Label>
                <CopyLine value={enroll.secret} />
              </div>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer select-none">{t('mfaShowUri')}</summary>
                <div className="mt-1">
                  <CopyLine value={enroll.otpauthUrl} />
                </div>
              </details>
              <div className="space-y-2">
                <Label htmlFor="enrollCode">{t('mfaEnterCode')}</Label>
                <Input
                  id="enrollCode"
                  value={enrollCode}
                  onChange={(e) => setEnrollCode(e.target.value)}
                  placeholder="123456"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={32}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  onClick={() => enableMut.mutate()}
                  disabled={enableMut.isPending || !enrollCode.trim()}
                >
                  {enableMut.isPending && <RefreshCw className="mr-1 h-3.5 w-3.5 animate-spin" />}
                  {t('confirmEnable')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setEnroll(null); setEnrollCode(''); }}>
                  {t('cancel')}
                </Button>
              </div>
            </div>
          ) : !data.mfa.enabled ? (
            <Button size="sm" onClick={() => setupMut.mutate()} disabled={setupMut.isPending}>
              <ShieldCheck className="mr-1 h-4 w-4" />
              {t('enableMfa')}
            </Button>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {t('recoveryLeft', { n: data.mfa.recoveryCodesLeft })}
              </p>
              {showDisable ? (
                <div className="space-y-2 rounded-md border p-3">
                  <Label className="text-xs">{t('disableHint')}</Label>
                  <Input
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder={t('currentPassword')}
                    autoComplete="current-password"
                  />
                  <Input
                    value={disableCode}
                    onChange={(e) => setDisableCode(e.target.value)}
                    placeholder={t('mfaEnterCode')}
                    inputMode="numeric"
                    maxLength={32}
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => disableMut.mutate()}
                      disabled={disableMut.isPending || !disablePassword || !disableCode}
                    >
                      {t('confirmDisable')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setShowDisable(false)}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="max-w-[180px]"
                    value={enrollCode}
                    onChange={(e) => setEnrollCode(e.target.value)}
                    placeholder={t('mfaEnterCode')}
                    inputMode="numeric"
                    maxLength={32}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => regenMut.mutate()}
                    disabled={regenMut.isPending || !enrollCode.trim()}
                  >
                    {t('regenerateRecovery')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setShowDisable(true)}>
                    {t('disableMfa')}
                  </Button>
                </div>
              )}
            </div>
          )}

          {recoveryCodes && (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
              <p className="mb-2 text-xs font-medium text-amber-800">{t('recoveryOnce')}</p>
              <div className="grid grid-cols-2 gap-1 font-mono text-xs sm:grid-cols-3">
                {recoveryCodes.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
              <Button size="sm" variant="ghost" className="mt-2" onClick={() => setRecoveryCodes(null)}>
                {t('savedThem')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── 修改口令 ── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Lock className="h-4 w-4" />
            {t('passwordTitle')}
          </CardTitle>
          <CardDescription>
            {t('passwordRules', {
              n: minLen,
              days: data.policy.password.maxAgeDays || t('never'),
            })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-xs">{t('currentPassword')}</Label>
              <Input type="password" value={curPwd} onChange={(e) => setCurPwd(e.target.value)} autoComplete="current-password" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('newPassword')}</Label>
              <Input type="password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} autoComplete="new-password" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('confirmPassword')}</Label>
              <Input type="password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} autoComplete="new-password" />
            </div>
          </div>
          {confirmPwd && newPwd !== confirmPwd && (
            <p className="text-xs text-destructive">{t('passwordMismatch')}</p>
          )}
          <Button
            size="sm"
            onClick={() => pwdMut.mutate()}
            disabled={pwdMut.isPending || !curPwd || !newPwd || newPwd !== confirmPwd}
          >
            <KeyRound className="mr-1 h-4 w-4" />
            {t('changePassword')}
          </Button>
        </CardContent>
      </Card>

      {/* ── 会话 ── */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <MonitorSmartphone className="h-4 w-4" />
                {t('sessionsTitle')}
              </CardTitle>
              <CardDescription>
                {t('sessionsSubtitle', {
                  idle: data.policy.session.idleMinutes,
                  abs: data.policy.session.absoluteHours,
                })}
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => revokeMut.mutate()}
              disabled={revokeMut.isPending || data.sessions.length <= 1}
            >
              {t('revokeOthers')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {data.sessions.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('noSessions')}</p>
          )}
          {data.sessions.map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-md border p-2 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate">{s.ip || t('unknownIp')}</span>
                  {s.current && <Badge variant="secondary" className="text-[10px]">{t('current')}</Badge>}
                  {s.mfaVerified && <Badge variant="outline" className="text-[10px]">MFA</Badge>}
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {(s.userAgent || '').slice(0, 80)}
                </p>
              </div>
              <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                {formatDateTime(s.lastSeenAt)}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
