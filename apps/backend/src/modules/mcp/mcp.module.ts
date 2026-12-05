import { Module } from '@nestjs/common';
import { SearchModule } from '../search/search.module';
import { KnowledgeBaseModule } from '../knowledge-base/knowledge-base.module';
import { AuditModule } from '../audit/audit.module';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

/**
 * MCP Server（2026-12-05）。
 *
 * 复用现有能力，不另造数据访问：
 * - 搜索：SearchService（4 实体 + 团队隔离）
 * - 知识库：KnowledgeBaseService.search（含 PRIVATE 角色过滤）
 * - 审计：AuditService（哈希链）
 * - 事件：EventsService（@Global）
 */
@Module({
  imports: [SearchModule, KnowledgeBaseModule, AuditModule],
  controllers: [McpController],
  providers: [McpService],
})
export class McpModule {}
