import { Module } from '@nestjs/common';
import { ApiTokensController } from './api-tokens.controller';
import { ApiTokensService } from './api-tokens.service';

/**
 * API Token 管理（2026-12-05 从 EE 下沉）。
 * 认证由全局 JwtAuthGuard 提供；本模块只负责创建/列表/吊销。
 */
@Module({
  controllers: [ApiTokensController],
  providers: [ApiTokensService],
  exports: [ApiTokensService],
})
export class ApiTokensModule {}
