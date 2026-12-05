import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../../prisma/prisma.service';
import { getSecret } from '../../../common/config/env-secrets';
import { SecurityPolicyService } from '../../security/security-policy.service';
import { SessionService } from '../../security/session.service';

// M-01：access token 可从 httpOnly cookie（pinecone-access）读取，
// 前端无需在 JS 内存持有 token（XSS 无法窃取）
const ACCESS_COOKIE = 'pinecone-access';

function extractAccessTokenFromCookie(req: any): string | null {
  const header: string | undefined = req?.headers?.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    // F-02：畸形 URL 编码（%ZZ 等）→ 视为无此 cookie（401），避免 URIError → 500
    if (key === ACCESS_COOKIE) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private prisma: PrismaService,
    private policyService: SecurityPolicyService,
    private sessionService: SessionService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        extractAccessTokenFromCookie,
      ]),
      ignoreExpiration: false,
      // 算法钉死：防 alg 混淆/none 算法攻击（OWASP JWT 最佳实践）
      algorithms: ['HS256'],
      secretOrKey: getSecret('JWT_ACCESS_SECRET', 32),
    });
  }

  async validate(payload: { sub: string; email: string; sid?: string; scope?: string }) {
    // 登录第二步的 mfaToken 与 access token 用同一签名密钥，必须显式区分，
    // 否则「只有密码、没过第二因子」的玩家能拿 mfaToken 直接调 API（绕过双因子）。
    if (payload.scope) {
      throw new UnauthorizedException('This token cannot be used for API access');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user) {
      throw new UnauthorizedException();
    }
    // 账号被禁用：即使 access token 未过期也立即拒绝（管理员禁用即时生效）
    if (user.active === false) {
      throw new UnauthorizedException('Account is disabled');
    }

    // 会话校验（等保 8.1.4.3）：空闲超时 / 绝对超时 / 改密踢下线。
    // 没有 sid 的 token 来自升级前的签名 → 一律要求重新登录。
    if (!payload.sid) {
      throw new UnauthorizedException('Session required, please sign in again');
    }
    const policy = await this.policyService.getPolicy();
    const alive = await this.sessionService.validate(payload.sid, policy);
    if (!alive) {
      throw new UnauthorizedException('Session expired');
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      isSystemAdmin: user.isSystemAdmin === true,
      // 供 MfaEnforcementGuard 判断"策略要求绑定但还没绑"，避免每请求再查一次用户
      totpEnabled: user.totpEnabled === true,
      sessionId: payload.sid,
    };
  }
}
