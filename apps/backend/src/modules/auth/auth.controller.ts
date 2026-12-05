import { Controller, Post, Get, Body, UseGuards, Req, Res, ForbiddenException, Logger } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Response } from 'express';
import { AuthService } from './auth.service';
import { MfaService } from '../security/mfa.service';
import { SessionService } from '../security/session.service';
import { SecurityPolicyService } from '../security/security-policy.service';
import { AuditService } from '../audit/audit.service';
import { Public } from '../../common/decorators/public.decorator';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshDto } from './dto/refresh.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';

const REFRESH_COOKIE = 'pinecone-refresh';
const REFRESH_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days, matches refresh token lifetime

// M-01：access token 也走 httpOnly cookie（前端不再存 localStorage，XSS 无法窃取）
const ACCESS_COOKIE = 'pinecone-access';
const ACCESS_MAX_AGE = 60 * 60 * 1000; // 1 hour, matches JWT expiresIn

// Cookie 策略说明（修复"详情页没有工作区"——跨 scheme cookie 不发送）：
// - 前端 http://localhost:6173 → 后端 https://localhost:3000 是跨 scheme（cross-site），
//   SameSite=Lax 的 cookie 在跨站 fetch 时不发送 → API 全 401 → 弹回登录页。
// - dev（后端 http + 前端 http，同站 localhost）：SameSite=Lax + Secure=false，
//   无证书/混合内容问题（2026-08-09 修复：HTTPS_ENABLED=false 后前后端同站）。
// - 生产：同 scheme 部署保持 Lax；P1-④ 修复——Secure 自动随请求 TLS 状态：
//   直连 HTTPS（req.secure）或反代 x-forwarded-proto: https 时自动 Secure，
//   显式 COOKIE_SECURE=true 仍可强制（F-003/P2-2 兼容）。
function cookieSecure(res: Response): boolean {
  const env = process.env.COOKIE_SECURE;
  if (env !== undefined && env !== '') return env === 'true' || env === '1';
  const req: any = res.req;
  return req?.secure === true || req?.headers?.['x-forwarded-proto'] === 'https';
}

function setAccessCookie(res: Response, token: string) {
  res.cookie(ACCESS_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(res),
    maxAge: ACCESS_MAX_AGE,
    path: '/',
  });
}

function clearAccessCookie(res: Response) {
  res.clearCookie(ACCESS_COOKIE, { path: '/' });
}

function setRefreshCookie(res: Response, token: string) {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(res),
    maxAge: REFRESH_MAX_AGE,
    path: '/',
  });
}

function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, { path: '/' });
}

/**
 * 同源校验（防登录 CSRF / 跨站 logout）。
 *
 * 关键认知（Verify2 P0 修复，2026-08-07）：开发拓扑 http://localhost:6173 → https://localhost:3000
 * 按 RFC 6265bis（site = scheme + domain）是 **cross-site**——真实浏览器对此类请求发送
 * `Sec-Fetch-Site: cross-site`。若以 SFS 为最高优先级会误杀真实浏览器合法请求（logout 403）。
 *
 * 正确策略：**Origin 优先**（浏览器跨站 POST 必带 Origin，且浏览器自动生成、不可伪造）：
 * - Origin 存在 → 比较 hostname（忽略 scheme 与端口）：同 hostname 放行（跨 scheme/跨端口同源合法），
 *   不同 hostname 拒绝（攻击者站点）。
 * - Origin 缺失（curl / 同站导航 / 老浏览器）→ 放行（宽松；攻击者跨站时浏览器必带 Origin）。
 * - Sec-Fetch-Site 仅作补充参考，不因 cross-site 单独拒绝（避免误杀跨 scheme 合法请求）。
 */
function isSameSiteRequest(req: any): boolean {
  const origin: string | undefined = req?.headers?.origin;
  if (origin) {
    try {
      const o = new URL(origin);
      // Express req.hostname 已剥离端口；URL.hostname 也不含端口——忽略端口（跨端口同 hostname 合法）
      if (o.hostname !== String(req?.hostname || '')) return false;
    } catch {
      return false; // 畸形 Origin 一律拒绝
    }
  }
  return true;
}

// Minimal cookie parser (avoids adding a cookie-parser dependency).
// Refresh token is only ever sent via the httpOnly cookie; the body field is
// kept for API clients (e.g. Swagger) that cannot manage cookies.
function readRefreshToken(req: any, dtoToken?: string): string {
  const header: string | undefined = req?.headers?.cookie;
  if (header) {
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const key = part.slice(0, idx).trim();
      // F-02：畸形 URL 编码（%ZZ 等）→ 视为无此 cookie，避免 URIError → 500
      if (key === REFRESH_COOKIE) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return '';
        }
      }
    }
  }
  return dtoToken || '';
}

class MfaVerifyDto {
  @IsString()
  @IsNotEmpty()
  mfaToken!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;
}

class MfaCodeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;
}

class MfaDisableDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;
}

class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  newPassword!: string;
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private authService: AuthService,
    private mfaService: MfaService,
    private sessionService: SessionService,
    private policyService: SecurityPolicyService,
    private audit: AuditService,
  ) {}

  // P3-5 修复：公开注册模式（供注册页提示是否需要邀请码/白名单；不敏感）
  @Public()
  @Get('registration-mode')
  @ApiOperation({ summary: 'Get current registration mode (open|whitelist|invite)' })
  getRegistrationMode() {
    return { mode: this.authService.getRegistrationMode() };
  }

  // Credential endpoints: 10 attempts/min per IP (brute-force mitigation, OWASP A07)
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('register')
  @ApiOperation({ summary: 'Register a new user' })
  async register(@Body() dto: RegisterDto, @Res({ passthrough: true }) res: Response) {
    const result = await this.authService.register(dto);
    setRefreshCookie(res, result.refreshToken);
    setAccessCookie(res, result.accessToken);
    const { refreshToken, ...safe } = result;
    return safe;
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @ApiOperation({ summary: 'Login with email and password' })
  async login(@Body() dto: LoginDto, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const result: any = await this.authService.login(dto, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });

    // 已绑定 TOTP：这一步不建立会话、不下发 cookie，只给 5 分钟有效的 mfaToken
    if (result.mfaRequired) {
      return { mfaRequired: true, mfaToken: result.mfaToken };
    }

    setRefreshCookie(res, result.refreshToken);
    setAccessCookie(res, result.accessToken);
    const { refreshToken, ...safe } = result;
    return safe;
  }

  /**
   * 双因子第二步：mfaToken + 动态码（或恢复码）→ 正式会话。
   * 限流比登录更紧：6 位数字空间小，必须防爆破。
   */
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('mfa/verify')
  @ApiOperation({ summary: 'Complete login with a TOTP or recovery code' })
  async verifyMfa(
    @Body() dto: MfaVerifyDto,
    @Req() req: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result: any = await this.authService.verifyMfaLogin(dto.mfaToken, dto.code, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    setRefreshCookie(res, result.refreshToken);
    setAccessCookie(res, result.accessToken);
    const { refreshToken, ...safe } = result;
    return safe;
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @ApiOperation({ summary: 'Refresh access token' })
  async refresh(
    @Req() req: any,
    @Body() dto: RefreshDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    // 🟠 登录 CSRF 防护：body 兜底（非 cookie）可被跨站 HTML 表单利用写入攻击者会话 cookie。
    // 凡 token 来自 body 而非 cookie，必须同源（Origin/Sec-Fetch-Site 校验）。
    if (dto?.refreshToken && !isSameSiteRequest(req)) {
      throw new ForbiddenException('Cross-site refresh is not allowed');
    }
    const token = readRefreshToken(req, dto?.refreshToken);
    const result = await this.authService.refresh(token);
    setRefreshCookie(res, result.refreshToken);
    setAccessCookie(res, result.accessToken);
    const { refreshToken, ...safe } = result;
    return safe;
  }

  // 忘记密码：5 次/min/IP（防邮箱枚举轰炸，OWASP A07）
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('forgot-password')
  @ApiOperation({ summary: 'Request a password reset token' })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto);
  }

  // 重置密码：10 次/min/IP
  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('reset-password')
  @ApiOperation({ summary: 'Reset password with a one-time token' })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Get current user profile' })
  getProfile(@Req() req: any) {
    return this.authService.getProfile(req.user.id);
  }

  // ============================================================
  // 安全设置（三级等保 8.1.4）：双因子 / 改密 / 会话
  // ============================================================

  /** 一次性拉齐安全设置页需要的所有状态，避免前端发 4 个请求 */
  @Get('security')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Security overview: MFA status, session list, effective policy' })
  async security(@Req() req: any) {
    const policy = await this.policyService.getPolicy();
    const [mfa, sessions] = await Promise.all([
      this.mfaService.status(req.user.id),
      this.sessionService.listActive(req.user.id, policy),
    ]);
    return {
      mfa,
      // 只暴露"会影响用户行为"的字段；锁定阈值等管理细节不下发
      policy: {
        password: { minLength: policy.password.minLength, maxAgeDays: policy.password.maxAgeDays },
        session: policy.session,
        mfa: policy.mfa,
      },
      sessions: sessions.map((s) => ({ ...s, current: s.id === req.user.sessionId })),
    };
  }

  @Post('mfa/setup')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Start TOTP enrollment (returns secret + otpauth URL)' })
  async mfaSetup(@Req() req: any) {
    return this.mfaService.beginEnrollment(req.user.id, req.user.email);
  }

  @Post('mfa/enable')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Confirm TOTP enrollment with a code; returns one-time recovery codes' })
  async mfaEnable(@Req() req: any, @Body() dto: MfaCodeDto) {
    const result = await this.mfaService.confirmEnrollment(req.user.id, dto.code);
    await this.audit.log({
      action: 'MFA_ENABLED',
      category: 'AUTH',
      actorId: req.user.id,
      actorEmail: req.user.email,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    return result;
  }

  @Post('mfa/disable')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Disable TOTP (requires password + current code)' })
  async mfaDisable(@Req() req: any, @Body() dto: MfaDisableDto) {
    const result = await this.mfaService.disable(req.user.id, dto.password, dto.code);
    await this.audit.log({
      action: 'MFA_DISABLED',
      category: 'AUTH',
      actorId: req.user.id,
      actorEmail: req.user.email,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    return result;
  }

  @Post('mfa/recovery-codes')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Regenerate recovery codes (requires a valid current code)' })
  async mfaRecovery(@Req() req: any, @Body() dto: MfaCodeDto) {
    const result = await this.mfaService.regenerateRecoveryCodes(req.user.id, dto.code);
    await this.audit.log({
      action: 'MFA_RECOVERY_CODES_REGENERATED',
      category: 'AUTH',
      actorId: req.user.id,
      actorEmail: req.user.email,
      ip: req.ip,
    });
    return result;
  }

  @Post('change-password')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Change own password (policy-enforced, revokes other sessions)' })
  async changePassword(@Req() req: any, @Body() dto: ChangePasswordDto) {
    return this.authService.changePassword(
      req.user.id,
      { currentPassword: dto.currentPassword, newPassword: dto.newPassword },
      {
        ip: req.ip,
        userAgent: req.headers?.['user-agent'],
        keepSessionId: req.user.sessionId,
      },
    );
  }

  @Post('sessions/revoke-others')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Revoke all other sessions of the current user' })
  async revokeOtherSessions(@Req() req: any) {
    const all = await this.policyService.getPolicy();
    const sessions = await this.sessionService.listActive(req.user.id, all);
    let revoked = 0;
    for (const s of sessions) {
      if (s.id === req.user.sessionId) continue;
      await this.sessionService.revoke(s.id, 'USER_REVOKED');
      revoked++;
    }
    await this.audit.log({
      action: 'SESSIONS_REVOKED_BY_USER',
      category: 'AUTH',
      actorId: req.user.id,
      actorEmail: req.user.email,
      ip: req.ip,
      detail: { revoked },
    });
    return { revoked };
  }

  // F-01 修复：logout 不依赖 access token（过期 access 也能注销）——
  // 凭 refresh cookie 撤销服务端 hash + 无条件清双 cookie。
  // 必须 @Public()：全局守卫下若要求有效 JWT，"过期 access 也能注销"的容错会失效。
  @Public()
  @Post('logout')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Logout and invalidate refresh token (works even with expired access token)' })
  async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
    // 2026-11-26 修复（退出登录后被弹回首页、无法回到登录页）：
    // 清 cookie 必须无条件先执行。原实现把 clearCookie 放在 CSRF 校验之后，
    // 一旦 isSameSiteRequest 判为跨站（例如反代改写了 Host、或前端用 IP 打开而
    // API 基址是 localhost），请求直接 403 → cookie 从没被清掉；前端却已清本地态
    // 并跳 /login，又因 cookie 仍在被弹回首页 → 死锁。
    // 清 cookie 本身没有副作用（最坏情况是用户被登出，DoS 级低危），因此不设前置条件。
    clearRefreshCookie(res);
    clearAccessCookie(res);

    if (!isSameSiteRequest(req)) {
      // 跨站请求：不撤销服务端会话（保留 CSRF 防护意图），只做本机 cookie 清理
      // 头字段来自请求方，先剥掉换行，避免日志注入（伪造多行日志）
      const safeOrigin = String(req?.headers?.origin ?? '-').replace(/[\r\n]/g, '');
      const safeHost = String(req?.hostname ?? '-').replace(/[\r\n]/g, '');
      this.logger.warn(
        `logout rejected by same-site check (origin=${safeOrigin} host=${safeHost}); cookies cleared locally only`,
      );
      return { message: 'Logged out locally' };
    }

    // 优先用 refresh cookie 定位会话；access token 有效时也可用 userId
    const refreshToken = readRefreshToken(req);
    if (refreshToken) {
      await this.authService.logoutByRefreshToken(refreshToken);
    } else if (req.user?.id) {
      await this.authService.logout(req.user.id);
    }
    return { message: 'Logged out successfully' };
  }
}
