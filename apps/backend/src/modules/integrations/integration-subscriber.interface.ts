import type { OutboxEvent } from '../events/events.service';

/**
 * 出站集成订阅者统一接口（2026-12-05）。
 *
 * 背景：社区版 event_outbox 原先由 PluginEventDispatcherService 独占认领，
 * 再挂第二个消费者（Slack / Git）会与它抢事件，导致随机漏投。
 * 现在只保留一个消费者（IntegrationDispatcherService），由它把同一事件
 * 扇出给所有订阅者。
 *
 * 投递语义：**至少一次**（at-least-once）。
 * 任一订阅者失败 → 整个事件 markFailed 进入指数退避，重试时成功的订阅者
 * 会再次收到同一事件。因此订阅者实现必须自带幂等：
 * - Git 回写：vcs_entity_links 唯一约束
 * - Slack：按 (channel, entity, action, 时间窗) 去重
 */
export interface IntegrationSubscriber {
  /** 订阅者标识（日志与错误信息用） */
  readonly name: string;

  /**
   * 当前实例是否存在任何已配置的订阅。
   * dispatcher 在完全空闲时直接跳过 outbox 认领，避免每 5 秒空转打库。
   */
  hasWork(): Promise<boolean>;

  /**
   * 投递单个事件。无兴趣时直接 return（视为成功）；
   * 失败必须抛错，由 dispatcher 统一记录并退避重试。
   */
  deliver(event: OutboxEvent): Promise<void>;
}

/** Nest 注入 token：订阅者数组 */
export const INTEGRATION_SUBSCRIBERS = Symbol('INTEGRATION_SUBSCRIBERS');
