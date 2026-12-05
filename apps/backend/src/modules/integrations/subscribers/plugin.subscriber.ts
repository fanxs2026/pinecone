import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { MarketplaceService } from '../../marketplace/marketplace.service';
import { OutboxEvent } from '../../events/events.service';
import { IntegrationSubscriber } from '../integration-subscriber.interface';

/**
 * 插件订阅者：把 outbox 事件送给工作区已安装插件的 onEvent 钩子。
 *
 * 从 PluginEventDispatcherService 抽出来的原逻辑，行为保持不变：
 * 事件名 = `${entityType}.${action}`，单插件失败由 MarketplaceService 内部隔离。
 */
@Injectable()
export class PluginSubscriber implements IntegrationSubscriber {
  readonly name = 'plugin';

  constructor(
    private readonly prisma: PrismaService,
    private readonly marketplace: MarketplaceService,
  ) {}

  async hasWork(): Promise<boolean> {
    const row = await this.prisma.installedPlugin.findFirst({ select: { id: true } });
    return Boolean(row);
  }

  async deliver(event: OutboxEvent): Promise<void> {
    if (!event.workspaceId) return;
    await this.marketplace.dispatchEvent(
      event.workspaceId,
      `${event.entityType}.${event.action}`,
      event.payload,
    );
  }
}
