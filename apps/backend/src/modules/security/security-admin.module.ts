import { Module } from '@nestjs/common';
import { SecurityModule } from './security.module';
import { AuditModule } from '../audit/audit.module';
import { SecurityAdminController } from './security-admin.controller';

/**
 * 平台安全策略管理面。
 * 单独成模块的原因：它同时依赖 SecurityModule（读写策略）与 AuditModule（写审计），
 * 若塞进 SecurityModule 会与 AuditModule 形成循环依赖。
 */
@Module({
  imports: [SecurityModule, AuditModule],
  controllers: [SecurityAdminController],
})
export class SecurityAdminModule {}
