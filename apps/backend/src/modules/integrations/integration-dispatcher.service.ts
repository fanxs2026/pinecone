import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { EventsService, OutboxEvent } from '../events/events.service';
import { getEffectiveEdition } from '../../common/config/edition';
import {
  INTEGRATION_SUBSCRIBERS,
  IntegrationSubscriber,
} from './integration-subscriber.interface';

/**
 * 统一出站事件分发器（2026-12-05，决策项 2）。
 *
 * 为什么只能有一个消费者：
 * `EventsService.claimPending` 用 `FOR UPDATE SKIP LOCKED` 做原子认领，
 * 再加第二个 consumer（Slack/Git 各一个）不会重复投递，但**事件会被随机一方拿走**，
 * 另一方永远看不到 → 漏投。所以把扇出收进单个消费者内部。
 *
 * 投递模型：at-least-once。逐个订阅者调用，收集失败；全部成功才归档，
 * 任一失败则整条事件退避重试（重试会重复投递成功的订阅者 → 订阅者必须幂等）。
 *
 * 版本边界：
 * - 社区版：默认启用（这是社区版唯一出站通道：插件 / Git / Slack）
 * - 企业版：默认关闭，EE 的 webhook 出站模块自带消费者；需要统一分发时
 *   显式设置 INTEGRATION_DISPATCHER_ENABLED=true（兼容旧 MARKETPLACE_EVENT_CONSUMER）
 */
@Injectable()
export class IntegrationDispatcherService {
  private readonly logger = new Logger(IntegrationDispatcherService.name);
  private running = false;

  constructor(
    private readonly events: EventsService,
    @Inject(INTEGRATION_SUBSCRIBERS)
    private readonly subscribers: IntegrationSubscriber[],
  ) {}

  private enabled(): boolean {
    const explicit = (process.env.INTEGRATION_DISPATCHER_ENABLED ?? '').trim().toLowerCase();
    if (explicit === 'false' || explicit === '0') return false;
    if (explicit === 'true' || explicit === '1') return true;

    // 兼容旧开关语义（2026-12-03 插件消费者）
    const legacy = (process.env.MARKETPLACE_EVENT_CONSUMER ?? '').trim().toLowerCase();
    if (legacy === 'false' || legacy === '0') return false;
    if (legacy === 'true' || legacy === '1') return true;

    return getEffectiveEdition() === 'community';
  }

  @Interval(5_000)
  async tick(): Promise<void> {
    if (this.running || !this.enabled()) return;
    this.running = true;
    try {
      // 完全没有任何订阅配置时不做带锁认领，避免空转打库
      if (!(await this.hasAnyWork())) return;

      const batch = await this.events.claimPending(20);
      if (batch.length === 0) return;

      for (const event of batch) {
        await this.deliverOne(event);
      }
    } catch (e) {
      this.logger.warn(`[dispatcher] tick failed: ${(e as Error)?.message ?? e}`);
    } finally {
      this.running = false;
    }
  }

  /** 任一订阅者报告有配置即认为有工作 */
  private async hasAnyWork(): Promise<boolean> {
    for (const sub of this.subscribers) {
      try {
        if (await sub.hasWork()) return true;
      } catch (e) {
        // 订阅者自检失败不应阻断其他订阅者；按"有工作"处理，让投递阶段暴露真实错误
        this.logger.warn(`[dispatcher] ${sub.name}.hasWork failed: ${(e as Error)?.message ?? e}`);
        return true;
      }
    }
    return false;
  }

  private async deliverOne(event: OutboxEvent): Promise<void> {
    const failures: string[] = [];
    for (const sub of this.subscribers) {
      try {
        await sub.deliver(event);
      } catch (e) {
        const message = (e as Error)?.message ?? 'unknown error';
        failures.push(`${sub.name}: ${message}`);
        this.logger.warn(
          `[dispatcher] ${sub.name} failed for ${event.entityType}.${event.action} (${event.id}): ${message}`,
        );
      }
    }

    if (failures.length > 0) {
      await this.events.markFailed(event.id, failures.join(' | '));
      return;
    }
    await this.events.markDelivered(event.id);
  }
}
