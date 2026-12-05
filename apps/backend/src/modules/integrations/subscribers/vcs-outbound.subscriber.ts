import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { OutboxEvent } from '../../events/events.service';
import { IntegrationSubscriber } from '../integration-subscriber.interface';
import { VcsService } from '../vcs/vcs.service';

/**
 * Git 出站订阅者（2026-12-05，Phase B3）。
 *
 * 只有配置了 accessToken 的仓库才参与出站回写——纯入站（只填 webhook secret）
 * 的配置 hasWork 返回 false，dispatcher 不会为它空转。
 */
@Injectable()
export class VcsOutboundSubscriber implements IntegrationSubscriber {
  readonly name = 'vcs';

  constructor(
    private readonly prisma: PrismaService,
    private readonly vcs: VcsService,
  ) {}

  async hasWork(): Promise<boolean> {
    const row = await this.prisma.githubConfig.findFirst({
      where: { enabled: true, accessTokenEnc: { not: null } },
      select: { id: true },
    });
    return Boolean(row);
  }

  async deliver(event: OutboxEvent): Promise<void> {
    await this.vcs.pushStatusComment({
      workspaceId: event.workspaceId,
      entityType: event.entityType,
      entityId: event.entityId,
      action: event.action,
      payload: event.payload,
    });
  }
}
