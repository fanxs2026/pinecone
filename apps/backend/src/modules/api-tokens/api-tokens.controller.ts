import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { WorkspaceRoleGuard } from '../../common/guards/workspace-role.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ApiTokensService } from './api-tokens.service';
import { CreateApiTokenDto } from './dto/create-api-token.dto';

/**
 * API Token 管理（2026-12-05 社区版开放）。
 *
 * 认证走全局 JwtAuthGuard（未标 @Public），权限要求工作区 ADMIN。
 * 明文 token 只在创建响应里出现一次，之后列表只返回 prefix。
 */
@ApiTags('API Tokens')
@ApiBearerAuth()
@Controller('workspaces/:wsId/api-tokens')
export class ApiTokensController {
  constructor(private readonly service: ApiTokensService) {}

  @Post()
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '创建 API Token（明文仅返回一次）' })
  create(
    @Param('wsId') wsId: string,
    @Body() dto: CreateApiTokenDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.service.create({
      workspaceId: wsId,
      name: dto.name,
      createdById: user.id,
      expiresInDays: dto.expiresInDays,
      scopes: dto.scopes,
    });
  }

  @Get()
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: 'API Token 列表（不含明文）' })
  list(@Param('wsId') wsId: string) {
    return this.service.list(wsId);
  }

  @Delete(':tokenId')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '吊销 API Token' })
  revoke(@Param('wsId') wsId: string, @Param('tokenId') tokenId: string) {
    return this.service.revoke(wsId, tokenId);
  }
}
