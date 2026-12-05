import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { ApiTokenGuard } from '../../common/guards/api-token.guard';
import { JsonRpcError, McpService } from './mcp.service';

/**
 * MCP Server 端点（2026-12-05）。
 *
 * 路由：POST /api/mcp。认证：`Authorization: Bearer pc_tok_...`。
 * - @Public() 让全局 JWT 守卫跳过，改由 ApiTokenGuard 校验
 * - JSON-RPC notification（无 id）返回 202 空响应，符合 Streamable HTTP 约定
 */
@ApiTags('mcp')
@Controller('mcp')
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post()
  @Public()
  @UseGuards(ApiTokenGuard)
  @HttpCode(200)
  @ApiOperation({ summary: 'MCP Server（JSON-RPC 2.0 / Bearer API Token）' })
  async handle(@Body() body: any, @Req() req: any, @Res({ passthrough: true }) res: Response) {
    const token = req.apiToken;
    const ctx = {
      workspaceId: token.workspaceId as string,
      actorId: token.createdById as string,
      scopes: Array.isArray(token.scopes) ? (token.scopes as string[]) : [],
      ip: req.ip as string | undefined,
      userAgent: req.headers?.['user-agent'] as string | undefined,
    };

    const id =
      body && typeof body === 'object' && !Array.isArray(body) ? (body.id ?? null) : null;

    try {
      const out = await this.mcp.handle(body, ctx);
      if (out === null) {
        res.status(202);
        return undefined;
      }
      return out;
    } catch (e) {
      if (e instanceof JsonRpcError) {
        return { jsonrpc: '2.0', id, error: { code: e.code, message: e.message } };
      }
      return { jsonrpc: '2.0', id, error: { code: -32603, message: 'Internal error' } };
    }
  }
}
