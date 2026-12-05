import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiConfigService } from './ai-config.service';
import { AiBuildService } from './ai-build.service';
import { SearchModule } from '../search/search.module';
import { AuditModule } from '../audit/audit.module';
import { QueryModule } from '../query/query.module';

/**
 * AI 能力（2026-12-01 从企业版移入社区版）。
 * 配置工作区级 BYO Endpoint：每个工作区自己填 Base URL / 模型 / API Key。
 *
 * 2026-12-05：Ask（实体 + KB 统一召回）与 Build（预览→确认→执行）。
 * SearchModule 提供实体召回；AuditModule 记录 AI Build 的写操作。
 */
@Module({
  imports: [SearchModule, AuditModule, QueryModule],
  controllers: [AiController],
  providers: [AiService, AiConfigService, AiBuildService],
  exports: [AiService, AiConfigService, AiBuildService],
})
export class AiModule {}
