import { Module } from '@nestjs/common';
import { SecurityPolicyService } from './security-policy.service';
import { SessionService } from './session.service';
import { MfaService } from './mfa.service';

/**
 * 安全能力模块（三级等保加固，2026-12-04）
 *
 * 只提供服务，不挂控制器——避免与 AuditModule 形成循环依赖
 * （审计要读安全策略，安全策略变更要写审计）。管理面端点见 SecurityAdminModule。
 */
@Module({
  providers: [SecurityPolicyService, SessionService, MfaService],
  exports: [SecurityPolicyService, SessionService, MfaService],
})
export class SecurityModule {}
