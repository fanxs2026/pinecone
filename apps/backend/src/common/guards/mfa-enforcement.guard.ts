import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { SecurityPolicyService } from '../../modules/security/security-policy.service';

/**
 * 双因子强制绑定守卫（等保 8.1.4.2）。
 *
 * 为什么必须放在后端：策略设为「全员强制」后，前端只是登录后跳到绑定页，
 * 用户可以无视提示直接用 API —— 那样"强制"等于装饰品，测评时一句 "不绑定也能用"
 * 就否掉了。这里在全局守卫链上硬拦：未绑定就只放行"绑定 MFA / 看我自己的状态 /
 * 改密 / 登出"这几个端点，其余一律 403 + `MFA_ENROLLMENT_REQUIRED`。
 *
 * 放行路径按"不绑定就没法自救"的原则挑：必须是用户完成绑定、或安全退出所需的全部端点。
 */
const ENROLLMENT_ALLOWED_PATHS = [
  '/api/auth/mfa/setup',
  '/api/auth/mfa/enable',
  '/api/auth/mfa/verify',
  '/api/auth/mfa/recovery-codes',
  '/api/auth/security',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/change-password',
  '/api/auth/sessions/revoke-others',
  // 安全策略配置入口必须放行，否则会把自己锁死：策略设为「全员强制」后，
  // 尚未绑定的平台管理员连"把策略改回可选"这一步都会被拦 403，系统再也回不去。
  // 该路径本身有 SystemAdminGuard，普通用户照样 403，不存在越权放大。
  '/api/admin/security/policy',
];

@Injectable()
export class MfaEnforcementGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private policyService: SecurityPolicyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest();
    const user = req.user;
    // 未认证交给 JwtAuthGuard（它先跑），这里不抢职责
    if (!user) return true;
    // 已绑定 → 放行
    if (user.totpEnabled === true) return true;

    const policy = await this.policyService.getPolicy();
    if (!this.policyService.requiresMfaEnrollment(policy, user)) return true;

    const path = (req.path || req.url || '').split('?')[0];
    if (ENROLLMENT_ALLOWED_PATHS.includes(path)) return true;

    throw new ForbiddenException({
      message: 'Two-factor authentication enrollment is required before using the API',
      code: 'MFA_ENROLLMENT_REQUIRED',
    });
  }
}
