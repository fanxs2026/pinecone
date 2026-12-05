import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { WorkspaceRoleGuard } from '../../../common/guards/workspace-role.guard';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Public } from '../../../common/decorators/public.decorator';
import { VcsService } from './vcs.service';
import { CreateVcsConfigDto, UpdateVcsConfigDto } from './dto/vcs-config.dto';

/**
 * 代码仓库集成 API（2026-12-05 社区版开放）。
 *
 * 路由从 EE 的 `/workspaces/:wsId/github` 调整为 `/workspaces/:wsId/vcs`：
 * 同一套能力覆盖 GitHub / GitLab / Gitee，路径不再绑定单一平台。
 */
@ApiTags('vcs')
@Controller('workspaces/:wsId/vcs')
export class VcsController {
  constructor(private readonly vcs: VcsService) {}

  @Get('configs')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '代码仓库配置列表' })
  list(@Param('wsId') wsId: string) {
    return this.vcs.list(wsId);
  }

  @Post('configs')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '添加代码仓库（返回一次性 webhook secret）' })
  create(@Param('wsId') wsId: string, @Body() dto: CreateVcsConfigDto) {
    return this.vcs.create(wsId, dto);
  }

  @Patch('configs/:id')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '更新仓库配置（启停 / 出站 token / 状态映射）' })
  update(@Param('wsId') wsId: string, @Param('id') id: string, @Body() dto: UpdateVcsConfigDto) {
    return this.vcs.update(wsId, id, dto);
  }

  @Delete('configs/:id')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '移除仓库配置' })
  remove(@Param('wsId') wsId: string, @Param('id') id: string) {
    return this.vcs.remove(wsId, id);
  }

  @Get('links')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @ApiOperation({ summary: '实体关联的 commit / PR 列表' })
  links(
    @Param('wsId') wsId: string,
    @Query('entityType') entityType: string,
    @Query('entityId') entityId: string,
  ) {
    return this.vcs.listLinksForEntity(wsId, entityType, entityId);
  }

  /**
   * 入站 webhook：公网可达，靠签名鉴权。
   * 必须读 `req.rawBody`——JSON parser 重排后的 body 与签名原文不一致。
   */
  @Post('webhook')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: '代码仓库 Webhook（GitHub HMAC / GitLab·Gitee Token 验签）' })
  webhook(
    @Param('wsId') wsId: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    return this.vcs.handleWebhook(wsId, raw, headers);
  }
}
