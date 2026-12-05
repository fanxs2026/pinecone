import { Injectable } from '@nestjs/common';
import { AuditService } from './modules/audit/audit.service';

@Injectable()
export class AppService {
  constructor(private readonly audit: AuditService) {}

  health() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'pinecone-api',
      version: '0.1.0',
      // 2026-12-05 审计 P3-7：审计写入失败会让「操作无痕」，但业务不报错——
      // 只暴露布尔（不暴露条数），让监控能发现缺口，又不给未授权者额外信息。
      audit: { degraded: this.audit.getFailureCount() > 0 },
    };
  }
}
