import { Module } from '@nestjs/common';
import { RegistrationAdminController } from './registration-admin.controller';
import { RegistrationAdminService } from './registration-admin.service';
import { SecurityModule } from '../security/security.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [SecurityModule, AuditModule],
  controllers: [RegistrationAdminController],
  providers: [RegistrationAdminService],
})
export class RegistrationAdminModule {}
