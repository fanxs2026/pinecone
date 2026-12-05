import { IntegrationDispatcherService } from './integration-dispatcher.service';
import { IntegrationSubscriber } from './integration-subscriber.interface';
import { OutboxEvent } from '../events/events.service';

/**
 * 统一分发器回归（2026-12-05，决策项 2）。
 *
 * 关键行为：
 * 1. 没有订阅者配置时不认领 outbox（零开销）
 * 2. 一条事件扇出给所有订阅者，全部成功才归档
 * 3. 任一订阅者失败 → 整条退避重试，错误信息带订阅者名
 * 4. 并发 tick 单飞
 * 5. 显式开关可禁用（企业版边界）
 */
describe('IntegrationDispatcherService', () => {
  const event = (id: string, entityType = 'STORY', action = 'CREATED'): OutboxEvent => ({
    id,
    workspaceId: 'ws-1',
    entityType,
    entityId: 'e-1',
    action,
    payload: { title: 't' },
    status: 'CLAIMED',
    attempts: 0,
    lastError: null,
    deliveredAt: null,
    createdAt: new Date(),
  });

  const subscriber = (name: string, opts: { work?: boolean; error?: Error } = {}) =>
    ({
      name,
      hasWork: jest.fn().mockResolvedValue(opts.work ?? true),
      deliver: opts.error
        ? jest.fn().mockRejectedValue(opts.error)
        : jest.fn().mockResolvedValue(undefined),
    }) as unknown as IntegrationSubscriber & {
      hasWork: jest.Mock;
      deliver: jest.Mock;
    };

  const make = (subs: IntegrationSubscriber[], claim: OutboxEvent[] = []) => {
    const events = {
      claimPending: jest.fn().mockResolvedValue(claim),
      markDelivered: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    const service = new IntegrationDispatcherService(events as never, subs);
    return { service, events };
  };

  beforeEach(() => {
    delete process.env.INTEGRATION_DISPATCHER_ENABLED;
    delete process.env.MARKETPLACE_EVENT_CONSUMER;
    delete process.env.PINE_EDITION;
  });

  it('没有任何订阅配置时不认领事件', async () => {
    const plugin = subscriber('plugin', { work: false });
    const { service, events } = make([plugin], [event('ev-1')]);
    await service.tick();
    expect(events.claimPending).not.toHaveBeenCalled();
  });

  it('同一事件扇出给所有订阅者，全部成功后归档', async () => {
    const plugin = subscriber('plugin');
    const vcs = subscriber('vcs');
    const { service, events } = make([plugin, vcs], [event('ev-1')]);
    await service.tick();
    expect(plugin.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 'ev-1' }));
    expect(vcs.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: 'ev-1' }));
    expect(events.markDelivered).toHaveBeenCalledWith('ev-1');
    expect(events.markFailed).not.toHaveBeenCalled();
  });

  it('单个订阅者失败 → 整条事件退避，错误带订阅者名，其他订阅者仍收到', async () => {
    const plugin = subscriber('plugin');
    const vcs = subscriber('vcs', { error: new Error('github 502') });
    const { service, events } = make([plugin, vcs], [event('ev-2')]);
    await service.tick();
    expect(plugin.deliver).toHaveBeenCalled();
    expect(vcs.deliver).toHaveBeenCalled();
    expect(events.markFailed).toHaveBeenCalledWith('ev-2', 'vcs: github 502');
    expect(events.markDelivered).not.toHaveBeenCalled();
  });

  it('并发 tick 不会重复认领（单飞锁）', async () => {
    const plugin = subscriber('plugin');
    const { service, events } = make([plugin], []);
    (events.claimPending as jest.Mock).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 30)),
    );
    await Promise.all([service.tick(), service.tick()]);
    expect(events.claimPending).toHaveBeenCalledTimes(1);
  });

  it('显式关闭开关时不认领（企业版走自己的 webhook 消费者）', async () => {
    process.env.INTEGRATION_DISPATCHER_ENABLED = 'false';
    const plugin = subscriber('plugin');
    const { service, events } = make([plugin], [event('ev-3')]);
    await service.tick();
    expect(events.claimPending).not.toHaveBeenCalled();
  });

  it('兼容旧开关 MARKETPLACE_EVENT_CONSUMER=false', async () => {
    process.env.MARKETPLACE_EVENT_CONSUMER = 'false';
    const plugin = subscriber('plugin');
    const { service, events } = make([plugin], [event('ev-4')]);
    await service.tick();
    expect(events.claimPending).not.toHaveBeenCalled();
  });

  it('workspaceId 为空的事件也会分发（订阅者自行决定是否处理）', async () => {
    const plugin = subscriber('plugin');
    const platformEvent = { ...event('ev-5'), workspaceId: null };
    const { service, events } = make([plugin], [platformEvent]);
    await service.tick();
    expect(plugin.deliver).toHaveBeenCalled();
    expect(events.markDelivered).toHaveBeenCalledWith('ev-5');
  });
});
