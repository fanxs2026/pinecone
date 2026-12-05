'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/stores/auth-store';
import { authApi } from '@/lib/auth-api';
import { apiBaseUrl } from '@/lib/runtime-config';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { useTranslations } from 'next-intl';
import { LanguageSwitcher } from '@/components/language-switcher';
import { KeyRound, Loader2 } from 'lucide-react';

interface SsoProvider {
  id: string;
  name: string;
  providerType: string;
}

export default function LoginPage() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // 浏览器密码管理器自动填充只写 DOM、不触发 onChange，React state 会一直是空值
  // → 界面上明明填好了，提交的却是空字符串（后端回报 "email must be an email"）。
  // 提交时以输入框的实际 DOM 值为准，作为 state 的兜底。
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [ssoLoading, setSsoLoading] = useState('');
  const [ssoProviders, setSsoProviders] = useState<SsoProvider[]>([]);
  // 双因子第二步：password 阶段通过后拿到一次性 mfaToken，才显示验证码输入
  const [mfaToken, setMfaToken] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const t = useTranslations('auth');
  const c = useTranslations('common');

  // 查询可用 SSO（登录页直接列出全部活跃 provider）
  useEffect(() => {
    fetch(`${apiBaseUrl()}/auth/sso/providers`)
      .then((r) => r.json())
      .then((data) => setSsoProviders(Array.isArray(data) ? data : []))
      .catch(() => setSsoProviders([]));
  }, []);

  const handleSso = async (providerId: string, providerType?: string) => {
    setSsoLoading(providerId);
    setError('');
    try {
      // SAML 与 OIDC 走不同的发起端点
      const endpoint =
        providerType === 'SAML'
          ? `/auth/saml/${providerId}/login`
          : `/auth/sso/${providerId}/authorize`;
      const res = await fetch(
        `${apiBaseUrl()}${endpoint}`,
        { headers: { Origin: window.location.origin } },
      );
      const data = await res.json();
      if (data?.url) {
        window.location.assign(data.url); // 跳转企业 IdP（外部地址，必须整页跳转）
      } else {
        setError(data?.message || t('ssoFailed'));
      }
    } catch (err: any) {
      setError(err?.message || t('ssoFailed'));
    } finally {
      setSsoLoading('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    // ── 第二步：双因子验证 ──
    if (mfaToken) {
      const code = mfaCode.trim();
      if (!code) {
        setError(t('mfaCodeRequired'));
        return;
      }
      setLoading(true);
      try {
        const res = await authApi.verifyMfa({ mfaToken, code });
        setAuth(res.user, res.accessToken);
        // 策略要求绑定双因子 / 口令已过期 → 直接送到安全设置页，不让人先干活再被拦
        router.push(res.mustEnrollMfa || res.passwordExpired ? '/settings?tab=security' : '/');
      } catch (err: any) {
        const msg = err?.response?.data?.message;
        setError(
          err?.response
            ? typeof msg === 'string' && msg !== 'Invalid verification code'
              ? msg
              : t('mfaFailed')
            : t('networkError'),
        );
      } finally {
        setLoading(false);
      }
      return;
    }

    // 以 DOM 实际值为准（自动填充兜底）；trim 掉复制粘贴带进来的空白
    const finalEmail = (emailRef.current?.value ?? email).trim();
    const finalPassword = passwordRef.current?.value ?? password;

    if (!finalEmail || !finalPassword) {
      setError(t('fillAllFields'));
      return;
    }

    setLoading(true);
    try {
      const res: any = await authApi.login({ email: finalEmail, password: finalPassword });

      // 账号已绑定 TOTP：后端此时不会下发任何可用凭据，只给 5 分钟有效的 mfaToken
      if (res.mfaRequired) {
        setMfaToken(res.mfaToken);
        setMfaCode('');
        return;
      }

      setAuth(res.user, res.accessToken);
      router.push('/');
    } catch (err: any) {
      const status = err?.response?.status;
      const raw = err?.response?.data?.message;
      const msg = Array.isArray(raw) ? raw[0] : raw;
      if (!err?.response) {
        // 拿不到响应 = 网络 / 证书 / 跨域，不能谎报成「密码错」
        setError(t('networkError'));
      } else if (status === 400) {
        // 校验失败通常是空值或格式问题，别归因到密码
        setError(t('fillAllFields'));
      } else {
        // 401 的英文 "Invalid credentials" 对用户没价值，走本地化文案；
        // 其他说明性文案（如账号被禁用）保留后端原文
        const friendly = msg && msg !== 'Invalid credentials' ? msg : t('loginFailed');
        setError(friendly);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 to-slate-100 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1 text-center">
          <CardTitle className="text-3xl font-bold tracking-tight">Pinecone</CardTitle>
          <CardDescription>{t('loginSubtitle')}</CardDescription>
          <LanguageSwitcher className="justify-center" />
        </CardHeader>
        <form onSubmit={handleSubmit}>
          <CardContent className="space-y-4">
            {error && (
              <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</div>
            )}
            {mfaToken ? (
              <div className="space-y-2">
                <Label htmlFor="mfaCode">{t('mfaCodeLabel')}</Label>
                <Input
                  id="mfaCode"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={32}
                />
                <p className="text-xs text-muted-foreground">{t('mfaCodeHint')}</p>
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-primary hover:underline"
                  onClick={() => {
                    setMfaToken('');
                    setMfaCode('');
                    setError('');
                  }}
                >
                  {t('mfaBackToPassword')}
                </button>
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="email">{c('email')}</Label>
                  <Input
                    id="email"
                    ref={emailRef}
                    type="email"
                    placeholder="name@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoComplete="email"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">{c('password')}</Label>
                  <Input
                    id="password"
                    ref={passwordRef}
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                  />
                </div>
                <div className="flex justify-end">
                  <Link href="/forgot-password" className="text-xs text-muted-foreground hover:text-primary hover:underline">
                    {t('forgotPassword')}
                  </Link>
                </div>
              </>
            )}
          </CardContent>
          <CardFooter className="flex flex-col space-y-4">
            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? t('loginLoading') : mfaToken ? t('mfaVerify') : c('login')}
            </Button>
            {ssoProviders.length > 0 && (
              <>
                <div className="flex w-full items-center gap-2">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-xs text-muted-foreground">{t('ssoDivider')}</span>
                  <div className="h-px flex-1 bg-border" />
                </div>
                {ssoProviders.map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={!!ssoLoading}
                    onClick={() => handleSso(p.id, p.providerType)}
                  >
                    {ssoLoading === p.id ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <KeyRound className="mr-2 h-4 w-4" />
                    )}
                    {t('ssoLoginWith', { name: p.name })}
                  </Button>
                ))}
              </>
            )}
            <p className="text-center text-sm text-muted-foreground">
              {t('noAccount')}{' '}
              <Link href="/register" className="font-medium text-primary hover:underline">
                {t('registerNow')}
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
