import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SystemAdminGuard } from '../../common/guards/system-admin.guard';
import { SecurityPolicyService } from './security-policy.service';
import { AuditService } from '../audit/audit.service';

class PasswordPolicyDto {
  @IsOptional() @IsInt() @Min(8) @Max(64) minLength?: number;
  @IsOptional() @IsBoolean() requireUppercase?: boolean;
  @IsOptional() @IsBoolean() requireLowercase?: boolean;
  @IsOptional() @IsBoolean() requireDigit?: boolean;
  @IsOptional() @IsBoolean() requireSymbol?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(3650) maxAgeDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(24) historyCount?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) lockoutThreshold?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1440) lockoutMinutes?: number;
}

class SessionPolicyDto {
  @IsOptional() @IsInt() @Min(5) @Max(1440) idleMinutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(720) absoluteHours?: number;
}

class MfaPolicyDto {
  @IsOptional() @IsIn(['optional', 'admins', 'all']) policy?: 'optional' | 'admins' | 'all';
}

class AuditPolicyDto {
  @IsOptional() @IsInt() @Min(30) @Max(3650) retentionDays?: number;
}

class UpdateSecurityPolicyDto {
  @IsOptional() password?: PasswordPolicyDto;
  @IsOptional() session?: SessionPolicyDto;
  @IsOptional() mfa?: MfaPolicyDto;
  @IsOptional() audit?: AuditPolicyDto;
}

/**
 * 平台安全策略管理面（仅平台管理员）。
 * 策略变更属于"重要管理操作"，必须留审计（等保 8.1.4.3）。
 */
@ApiTags('Security')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@Controller('admin/security')
export class SecurityAdminController {
  constructor(
    private policyService: SecurityPolicyService,
    private audit: AuditService,
  ) {}

  @Get('policy')
  @ApiOperation({ summary: '读取当前安全策略（口令/会话/MFA/审计留存）' })
  getPolicy() {
    return this.policyService.getPolicy();
  }

  @Put('policy')
  @ApiOperation({ summary: '更新安全策略（超出合法范围的值会被收敛到边界，不会把系统锁死）' })
  async updatePolicy(@Body() dto: UpdateSecurityPolicyDto, @Req() req: any) {
    const before = await this.policyService.getPolicy();
    const after = await this.policyService.updatePolicy(dto);
    await this.audit.log({
      action: 'SECURITY_POLICY_UPDATED',
      category: 'ADMIN',
      actorId: req.user?.id,
      actorEmail: req.user?.email,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
      detail: { before, after },
    });
    return after;
  }
}
