import { Module, OnModuleInit } from '@nestjs/common';
import { TelemetryController } from './telemetry.controller';
import { TelemetryService } from './telemetry.service';

@Module({
  controllers: [TelemetryController],
  providers: [TelemetryService],
  exports: [TelemetryService],
})
export class TelemetryModule implements OnModuleInit {
  constructor(private telemetryService: TelemetryService) {}

  onModuleInit() {
    // 不阻塞启动：离线/内网环境下这次请求最多等 3s 超时，不能拖慢服务启动。
    // 失败静默（只打一条 warn），不影响任何功能。
    void this.telemetryService.runStartupTasks();
  }
}
