import {
  DEFAULT_SECURITY_POLICY,
  normalizePolicy,
  SecurityPolicyService,
} from './security-policy.service';

describe('SecurityPolicy', () => {
  describe('normalizePolicy（管理员乱填不能把系统锁死）', () => {
    it('空输入返回默认值', () => {
      expect(normalizePolicy(undefined)).toEqual(DEFAULT_SECURITY_POLICY);
      expect(normalizePolicy({})).toEqual(DEFAULT_SECURITY_POLICY);
    });

    it('低于下限的值被抬到边界', () => {
      const p = normalizePolicy({
        password: { minLength: 1, lockoutThreshold: -5, lockoutMinutes: 0, historyCount: -1 },
        session: { idleMinutes: 0, absoluteHours: 0 },
        audit: { retentionDays: 1 },
      });
      expect(p.password.minLength).toBe(8);
      expect(p.password.lockoutThreshold).toBe(0);
      expect(p.password.lockoutMinutes).toBe(1);
      expect(p.password.historyCount).toBe(0);
      // 空闲下限 5 分钟：配成 0 会让用户"刚登录就掉线"
      expect(p.session.idleMinutes).toBe(5);
      expect(p.session.absoluteHours).toBe(1);
      expect(p.audit.retentionDays).toBe(30);
    });

    it('高于上限的值被压到边界', () => {
      const p = normalizePolicy({
        password: { minLength: 999, lockoutMinutes: 99999 },
        session: { idleMinutes: 99999, absoluteHours: 99999 },
      });
      expect(p.password.minLength).toBe(64);
      expect(p.password.lockoutMinutes).toBe(1440);
      expect(p.session.idleMinutes).toBe(1440);
      expect(p.session.absoluteHours).toBe(720);
    });

    it('非法枚举回退默认，非数字转默认', () => {
      const p = normalizePolicy({ mfa: { policy: 'everyone' }, password: { minLength: 'abc' } });
      expect(p.mfa.policy).toBe('optional');
      expect(p.password.minLength).toBe(DEFAULT_SECURITY_POLICY.password.minLength);
    });
  });

  describe('assertPasswordStrength', () => {
    const svc = new SecurityPolicyService({} as never);
    const strict = DEFAULT_SECURITY_POLICY;

    it('合格口令通过', () => {
      expect(() => svc.assertPasswordStrength('Str0ng!Passw0rd', strict)).not.toThrow();
    });

    it('逐项命中缺失的字符类别', () => {
      const grab = (pwd: string): string[] => {
        try {
          svc.assertPasswordStrength(pwd, strict);
          return [];
        } catch (e: any) {
          return e.getResponse?.().issues ?? [];
        }
      };
      expect(grab('alllowercase1!')).toContain('NEED_UPPERCASE');
      expect(grab('ALLUPPERCASE1!')).toContain('NEED_LOWERCASE');
      expect(grab('NoDigitsHere!!')).toContain('NEED_DIGIT');
      expect(grab('NoSymbols1234')).toContain('NEED_SYMBOL');
      expect(grab('Sh0rt!')).toContain('TOO_SHORT');
    });

    it('拒绝把邮箱/姓名塞进口令', () => {
      expect(() =>
        svc.assertPasswordStrength('fanxs2026!A', strict, { email: 'fanxs2026@126.com' }),
      ).toThrow();
      expect(() =>
        svc.assertPasswordStrength('ZhangSan!2026', strict, { name: 'ZhangSan' }),
      ).toThrow();
    });

    it('超长口令被拒（防 DoS：scrypt 处理超大输入）', () => {
      const long = 'Aa1!' + 'x'.repeat(200);
      expect(() => svc.assertPasswordStrength(long, strict)).toThrow();
    });
  });

  describe('有效期与 MFA 档位', () => {
    const svc = new SecurityPolicyService({} as never);
    const policy = { ...DEFAULT_SECURITY_POLICY, password: { ...DEFAULT_SECURITY_POLICY.password, maxAgeDays: 90 } };

    it('口令过期判定基于 passwordChangedAt', () => {
      const old = new Date(Date.now() - 100 * 86400_000);
      const fresh = new Date(Date.now() - 10 * 86400_000);
      expect(svc.isPasswordExpired(policy, { passwordChangedAt: old })).toBe(true);
      expect(svc.isPasswordExpired(policy, { passwordChangedAt: fresh })).toBe(false);
    });

    it('maxAgeDays=0 表示永不过期', () => {
      const never = { ...policy, password: { ...policy.password, maxAgeDays: 0 } };
      expect(svc.isPasswordExpired(never, { passwordChangedAt: new Date(0) })).toBe(false);
    });

    it('MFA 档位：optional 不强制 / admins 只逼管理员 / all 全员', () => {
      const mk = (p: string) => ({ ...DEFAULT_SECURITY_POLICY, mfa: { policy: p as never } });
      expect(svc.requiresMfaEnrollment(mk('optional'), { isSystemAdmin: true })).toBe(false);
      expect(svc.requiresMfaEnrollment(mk('admins'), { isSystemAdmin: true })).toBe(true);
      expect(svc.requiresMfaEnrollment(mk('admins'), { isSystemAdmin: false })).toBe(false);
      expect(svc.requiresMfaEnrollment(mk('all'), { isSystemAdmin: false })).toBe(true);
    });
  });
});
