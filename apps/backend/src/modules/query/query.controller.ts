import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { WorkspaceRoleGuard } from '../../common/guards/workspace-role.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { EntityQueryService } from './entity-query.service';
import { parseDsl } from './dsl-parser';
import { QueryDto } from './dto/query.dto';

/**
 * 实体结构化查询（2026-12-05）。
 *
 * 只接受 DSL 字符串：LLM/前端都先转成 DSL，服务端解析成白名单 filter，
 * 避免直接传 JSON where 带来的字段注入与越权面。
 */
@ApiTags('query')
@Controller('workspaces/:wsId/query')
export class QueryController {
  constructor(private readonly service: EntityQueryService) {}

  @Post()
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: '结构化查询：is:open assignee:me overdue:true type:story 关键词',
  })
  async run(@Param('wsId') wsId: string, @Body() dto: QueryDto, @Req() req: any) {
    const { filter, errors } = parseDsl(dto.dsl);
    if (dto.limit) filter.limit = dto.limit;

    const result = await this.service.run(wsId, filter, {
      userId: req.user.id,
      role: req?.workspaceMember?.role ?? 'VIEWER',
    });

    return { ...result, parseErrors: errors };
  }
}
