import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { EventsService } from '../events/events.service';
import { MarketplaceService } from './marketplace.service';
import { getEffectiveEdition } from '../../common/config/edition';

/**
 * 插件事件消费者（2026-12-03）。
 *
 * 补齐历史缺口：`MarketplaceService.dispatchEvent` 早已存在，但 outbox 没有消费者，
 * 已安装的 webhook 插件**从来不会被触发**（事件只写进 event_outbox 就躺在那里）。
 * 这里接手 outbox 的认领/投递/归档，把事件真正送到插件的 onEvent 钩子。
 *
 * 版本边界：EE 的 Webhook 出站模块自带消费者，企业版默认不启用本消费者，
 * 需要时用 MARKETPLACE_EVENT_CONSUMER=true 显式打开（避免同一事件被两个消费者抢）。
 */
@Injectable()
export class PluginEventDispatcherService {
  private readonly logger = new Logger(PluginEventDispatcherService.name);
  private running = false;

  constructor(
    private prisma: PrismaService,
    private events: EventsService,
    private marketplace: MarketplaceService,
  ) {}

  private enabled(): boolean {
    const flag = (process.env.MARKETPLACE_EVENT_CONSUMER ?? '').trim().toLowerCase();
    if (flag === 'false' || flag === '0') return false;
    if (flag === 'true' || flag === '1') return true;
    return getEffectiveEdition() === 'community';
  }

  @Interval(5_000)
  async tick(): Promise<void> {
    if (this.running || !this.enabled()) return;
    this.running = true;
    try {
      // 没有任何工作区安装插件时，不做任何带锁认领（避免无谓 DB 压力）
      const anyInstalled = await this.prisma.installedPlugin.findFirst({ select: { id: true } });
      if (!anyInstalled) return;

      const batch = await this.events.claimPending(20);
      if (batch.length === 0) return;

      for (const event of batch) {
        const eventName = `${event.entityType}.${event.action}`;
        try {
          await this.marketplace.dispatchEvent(event.workspaceId, eventName, event.payload);
          await this.events.markDelivered(event.id);
        } catch (e) {
          const message = (e as Error)?.message ?? 'unknown error';
          this.logger.warn(`[plugin] dispatch ${eventName} (${event.id}) failed: ${message}`);
          await this.events.markFailed(event.id, message);
        }
      }
    } catch (e) {
      this.logger.warn(`[plugin] consumer tick failed: ${(e as Error)?.message ?? e}`);
    } finally {
      this.running = false;
    }
  }
}
