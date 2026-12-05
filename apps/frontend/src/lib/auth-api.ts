import apiClient from './api';

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  name: string;
  inviteCode?: string;
}

export interface AuthResponse {
  accessToken: string;
  /** 兼容字段：M-01 起 refresh token 仅存 httpOnly cookie（pinecone-refresh），后端响应不再下发 */
  refreshToken?: string;
  user: {
    id: string;
    email: string;
    name: string;
  };
  /** 已绑定双因子时不会返回 token，只返回这个（5 分钟有效） */
  mfaRequired?: boolean;
  mfaToken?: string;
  /** 策略要求绑定但用户还没绑 → 前端强制跳安全设置页 */
  mustEnrollMfa?: boolean;
  /** 口令过期 → 前端提示并引导改密 */
  passwordExpired?: boolean;
}

export interface SecurityOverview {
  mfa: { enabled: boolean; enrolledAt: string | null; recoveryCodesLeft: number };
  policy: {
    password: { minLength: number; maxAgeDays: number };
    session: { idleMinutes: number; absoluteHours: number };
    mfa: { policy: 'optional' | 'admins' | 'all' };
  };
  sessions: Array<{
    id: string;
    ip: string | null;
    userAgent: string | null;
    mfaVerified: boolean;
    createdAt: string;
    lastSeenAt: string;
    current: boolean;
  }>;
}

export const authApi = {
  login: async (data: LoginRequest): Promise<AuthResponse> => {
    const res = await apiClient.post('/auth/login', data);
    return res.data;
  },

  /** 双因子第二步：用 mfaToken + 动态码/恢复码换正式会话 */
  verifyMfa: async (data: { mfaToken: string; code: string }): Promise<AuthResponse> => {
    const res = await apiClient.post('/auth/mfa/verify', data);
    return res.data;
  },

  security: async (): Promise<SecurityOverview> => {
    const res = await apiClient.get('/auth/security');
    return res.data;
  },

  mfaSetup: async (): Promise<{ secret: string; otpauthUrl: string }> => {
    const res = await apiClient.post('/auth/mfa/setup');
    return res.data;
  },

  mfaEnable: async (code: string): Promise<{ recoveryCodes: string[] }> => {
    const res = await apiClient.post('/auth/mfa/enable', { code });
    return res.data;
  },

  mfaDisable: async (password: string, code: string): Promise<{ ok: boolean }> => {
    const res = await apiClient.post('/auth/mfa/disable', { password, code });
    return res.data;
  },

  mfaRegenerateRecovery: async (code: string): Promise<{ recoveryCodes: string[] }> => {
    const res = await apiClient.post('/auth/mfa/recovery-codes', { code });
    return res.data;
  },

  changePassword: async (data: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{ success: boolean; revokedSessions: number }> => {
    const res = await apiClient.post('/auth/change-password', data);
    return res.data;
  },

  revokeOtherSessions: async (): Promise<{ revoked: number }> => {
    const res = await apiClient.post('/auth/sessions/revoke-others');
    return res.data;
  },

  register: async (data: RegisterRequest): Promise<AuthResponse> => {
    const res = await apiClient.post('/auth/register', data);
    return res.data;
  },

  forgotPassword: async (data: { email: string }): Promise<{ emailSent: boolean; mode: string; resetToken?: string }> => {
    const res = await apiClient.post('/auth/forgot-password', data);
    return res.data;
  },

  resetPassword: async (data: { token: string; newPassword: string }): Promise<{ success: boolean }> => {
    const res = await apiClient.post('/auth/reset-password', data);
    return res.data;
  },

  refresh: async (): Promise<AuthResponse> => {
    // P1-3（2026-08-21）：契约对齐——refresh token 已迁移到 httpOnly cookie（pinecone-refresh），
    // 由浏览器自动携带（apiClient 默认 withCredentials），不再从内存/body 传递；
    // 与 api.ts 拦截器 doRefresh() 走同一路径（历史遗留的内存 refreshToken 路径已删除）。
    const res = await apiClient.post('/auth/refresh', {}, { withCredentials: true });
    return res.data;
  },

  me: async () => {
    const res = await apiClient.get('/auth/me');
    return res.data;
  },
};
