import { Module } from '@nestjs/common';
import { QueryController } from './query.controller';
import { EntityQueryService } from './entity-query.service';

/**
 * 结构化查询（2026-12-05）。
 * 只有 EntityQueryService 能拼 where：DSL 与后续 LLM 意图映射共用。
 */
@Module({
  controllers: [QueryController],
  providers: [EntityQueryService],
  exports: [EntityQueryService],
})
export class QueryModule {}
