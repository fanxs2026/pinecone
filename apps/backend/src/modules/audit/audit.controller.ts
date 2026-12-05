import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SystemAdminGuard } from '../../common/guards/system-admin.guard';
import { AuditService } from './audit.service';

/**
 * 审计日志管理面（仅平台管理员）。
 *
 * 两个必须存在的端点（等保测评会现场演示）：
 * - GET /admin/audit/logs   查得到、能按时间/人/动作过滤
 * - GET /admin/audit/verify 能证明日志没被改过（哈希链校验）
 */
@ApiTags('Audit')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@Controller('admin/audit')
export class AuditController {
  constructor(private audit: AuditService) {}

  @Get('logs')
  @ApiOperation({ summary: '分页查询审计日志（按时间倒序）' })
  @ApiQuery({ name: 'category', required: false, description: 'AUTH | ADMIN | DATA | SYSTEM' })
  @ApiQuery({ name: 'action', required: false })
  @ApiQuery({ name: 'result', required: false, description: 'SUCCESS | FAILURE' })
  @ApiQuery({ name: 'actorId', required: false })
  @ApiQuery({ name: 'from', required: false, description: 'ISO 时间' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO 时间' })
  @ApiQuery({ name: 'skip', required: false })
  @ApiQuery({ name: 'take', required: false })
  list(
    @Query('category') category?: string,
    @Query('action') action?: string,
    @Query('result') result?: string,
    @Query('actorId') actorId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('skip') skip?: string,
    @Query('take') take?: string,
  ) {
    return this.audit.list({
      category,
      action,
      result,
      actorId,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      skip: skip ? Number(skip) : undefined,
      take: take ? Number(take) : undefined,
    });
  }

  @Get('verify')
  @ApiOperation({ summary: '校验审计日志哈希链完整性（返回第一个断点，便于取证）' })
  verify() {
    return this.audit.verifyChain();
  }

  @Post('archive')
  @ApiOperation({ summary: '手动触发归档 + 过期清理（默认每日 02:15 自动执行）' })
  async archive(@Req() req: any) {
    const result = await this.audit.archiveNow();
    await this.audit.log({
      action: 'AUDIT_ARCHIVE_TRIGGERED',
      category: 'ADMIN',
      actorId: req.user?.id,
      actorEmail: req.user?.email,
      ip: req.ip,
      detail: result,
    });
    return result;
  }
}
