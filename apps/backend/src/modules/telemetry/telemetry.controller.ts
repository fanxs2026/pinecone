import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/decorators/public.decorator';
import { TelemetryService } from './telemetry.service';

/**
 * 仅保留实例侧（客户端）能力：更新检查。
 *
 * 数据源是**公开静态清单**（默认并行尝试 jsDelivr / raw.githubusercontent / Gitee 的
 * version.json），客户端只 GET、不携带任何标识，服务器侧收不到数据 —— 与遥测无关。
 *
 * 已下线：
 * - 2026-11-28 `POST /telemetry/ping`（匿名上报接收端，无消费方且表无限增长）
 * - 2026-11-28 `GET /telemetry/instances`、`GET /telemetry/summary`（平台管理面）
 * - 2026-12-02 实例心跳（`instance_heartbeats` 表只写不读，一并删除）
 */
@ApiTags('Telemetry')
@Controller('telemetry')
export class TelemetryController {
  constructor(private telemetryService: TelemetryService) {}

  /** 更新检查：读取公开版本清单，返回有无新版本。限流防被刷成出站请求放大器。 */
  @Get('updates/check')
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Check latest version from a public manifest (read-only, no upstream reporting)' })
  checkUpdate() {
    return this.telemetryService.checkUpdate();
  }
}
