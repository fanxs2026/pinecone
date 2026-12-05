import { Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { SecurityModule } from '../security/security.module';

/** 审计日志（等保 8.1.4.3）：写入 service + 平台管理面查询/校验端点 */
@Module({
  imports: [SecurityModule],
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
