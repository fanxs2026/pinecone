import { Module } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiConfigService } from './ai-config.service';

/**
 * AI 能力（2026-12-01 从企业版移入社区版）。
 * 配置工作区级 BYO Endpoint：每个工作区自己填 Base URL / 模型 / API Key。
 */
@Module({
  controllers: [AiController],
  providers: [AiService, AiConfigService],
  exports: [AiService, AiConfigService],
})
export class AiModule {}
