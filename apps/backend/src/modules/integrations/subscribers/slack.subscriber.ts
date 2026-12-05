import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { OutboxEvent } from '../../events/events.service';
import { IntegrationSubscriber } from '../integration-subscriber.interface';
import { SlackService } from '../slack/slack.service';

/**
 * Slack 出站订阅者（2026-12-05）。
 *
 * 只有配置了默认频道且启用的绑定才参与出站；纯入站（无频道）不触发认领。
 * 投递语义 at-least-once：Slack 无天然幂等键，重试可能重复发消息（可接受）。
 */
@Injectable()
export class SlackSubscriber implements IntegrationSubscriber {
  readonly name = 'slack';

  constructor(
    private readonly prisma: PrismaService,
    private readonly slack: SlackService,
  ) {}

  async hasWork(): Promise<boolean> {
    const row = await this.prisma.slackConnection.findFirst({
      where: { enabled: true, defaultChannelId: { not: null } },
      select: { id: true },
    });
    return Boolean(row);
  }

  async deliver(event: OutboxEvent): Promise<void> {
    await this.slack.notifyEntityEvent({
      workspaceId: event.workspaceId,
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      payload: event.payload,
    });
  }
}
