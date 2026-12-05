import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { WorkspaceRoleGuard } from '../../../common/guards/workspace-role.guard';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Public } from '../../../common/decorators/public.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { SlackService } from './slack.service';
import { SaveSlackConfigDto } from './dto/slack-config.dto';

/** 工作区管理员配置 Slack 绑定 */
@ApiTags('slack')
@Controller('workspaces/:wsId/slack')
export class SlackController {
  constructor(private readonly slack: SlackService) {}

  @Get('config')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '读取 Slack 绑定配置（脱敏）' })
  getConfig(@Param('wsId') wsId: string) {
    return this.slack.getView(wsId);
  }

  @Put('config')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '保存 Slack 绑定（Bot Token / Signing Secret / 默认频道）' })
  saveConfig(
    @Param('wsId') wsId: string,
    @Body() dto: SaveSlackConfigDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.slack.save(wsId, dto, user.id);
  }

  @Delete('config')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '解除 Slack 绑定' })
  removeConfig(@Param('wsId') wsId: string) {
    return this.slack.remove(wsId);
  }
}

/**
 * Slack 平台回调（公网可达，靠签名鉴权）。
 * 路由不带 wsId：Slack 请求只带 team_id，服务端反查绑定关系。
 */
@ApiTags('slack')
@Controller('integrations/slack')
export class SlackWebhookController {
  constructor(private readonly slack: SlackService) {}

  @Post('events')
  @Public()
  @ApiOperation({ summary: 'Slack Events API（url_verification / app_mention）' })
  events(
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
    return this.slack.handleEvent(raw, headers);
  }

  @Post('commands')
  @Public()
  @ApiOperation({ summary: 'Slack Slash Command（/pinecone create | help）' })
  commands(
    @Req() req: RawBodyRequest<Request>,
    @Headers() headers: Record<string, string | undefined>,
  ) {
    const raw = req.rawBody ? req.rawBody.toString('utf8') : '';
    return this.slack.handleCommand(raw, headers);
  }
}
