import { Module } from '@nestjs/common';
import { MarketplaceModule } from '../marketplace/marketplace.module';
import { AuditModule } from '../audit/audit.module';
import { IntegrationDispatcherService } from './integration-dispatcher.service';
import { INTEGRATION_SUBSCRIBERS } from './integration-subscriber.interface';
import { PluginSubscriber } from './subscribers/plugin.subscriber';
import { VcsOutboundSubscriber } from './subscribers/vcs-outbound.subscriber';
import { SlackSubscriber } from './subscribers/slack.subscriber';
import { VcsController } from './vcs/vcs.controller';
import { VcsService } from './vcs/vcs.service';
import { SlackController, SlackWebhookController } from './slack/slack.controller';
import { SlackService } from './slack/slack.service';

/**
 * 出站集成 + 代码仓库 + Slack（2026-12-05）。
 *
 * 单一消费者 + 多订阅者：
 * - IntegrationDispatcherService 独占 event_outbox 认领
 * - 订阅者以数组注入：插件 / VCS 出站 / Slack；以后加订阅者只改这一处
 *
 * 代码仓库集成（决策项 1：从 EE 下沉）：
 * - 入站 webhook + 关联引擎 + PR merged 状态回写
 * - 出站评论回写
 *
 * Slack 双向（2026-12-05）：
 * - 入站 Events API / Slash Command（公开路由 + 签名）
 * - 出站状态通知（默认频道）
 *
 * 注意：本模块**不导出** dispatcher，避免 MarketplaceModule 反向依赖造成循环。
 */
@Module({
  imports: [MarketplaceModule, AuditModule],
  controllers: [VcsController, SlackController, SlackWebhookController],
  providers: [
    VcsService,
    SlackService,
    PluginSubscriber,
    VcsOutboundSubscriber,
    SlackSubscriber,
    {
      provide: INTEGRATION_SUBSCRIBERS,
      useFactory: (
        plugin: PluginSubscriber,
        vcs: VcsOutboundSubscriber,
        slack: SlackSubscriber,
      ) => [plugin, vcs, slack],
      inject: [PluginSubscriber, VcsOutboundSubscriber, SlackSubscriber],
    },
    IntegrationDispatcherService,
  ],
  exports: [VcsService, SlackService],
})
export class IntegrationsModule {}
