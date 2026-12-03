import { PluginEventDispatcherService } from './plugin-event-dispatcher.service';

/**
 * 插件事件消费者回归（2026-12-03）。
 * 补齐历史缺口后的关键行为：outbox 事件必须真正送到已安装插件的 onEvent，
 * 成功归档 / 失败退避，以及没有插件时的零开销路径。
 */
describe('PluginEventDispatcherService', () => {
  const makeService = (overrides: {
    anyInstalled?: boolean;
    claim?: unknown[];
    dispatchError?: Error;
  }) => {
    const prisma = {
      installedPlugin: { findFirst: jest.fn().mockResolvedValue(overrides.anyInstalled ? { id: 'p1' } : null) },
    };
    const events = {
      claimPending: jest.fn().mockResolvedValue(overrides.claim ?? []),
      markDelivered: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    const marketplace = {
      dispatchEvent: overrides.dispatchError
        ? jest.fn().mockRejectedValue(overrides.dispatchError)
        : jest.fn().mockResolvedValue(undefined),
    };
    const service = new PluginEventDispatcherService(prisma as never, events as never, marketplace as never);
    return { service, prisma, events, marketplace };
  };

  const event = (id: string, entityType: string, action: string) => ({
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

  beforeEach(() => {
    delete process.env.MARKETPLACE_EVENT_CONSUMER;
    delete process.env.PINE_EDITION;
  });

  it('没有插件安装时直接返回，不认领事件', async () => {
    const { service, events, prisma } = makeService({ anyInstalled: false });
    await service.tick();
    expect(prisma.installedPlugin.findFirst).toHaveBeenCalled();
    expect(events.claimPending).not.toHaveBeenCalled();
  });

  it('事件名按 ENTITY.ACTION 组装并投递给插件，成功后归档', async () => {
    const { service, events, marketplace } = makeService({
      anyInstalled: true,
      claim: [event('ev-1', 'STORY', 'CREATED')],
    });
    await service.tick();
    expect(marketplace.dispatchEvent).toHaveBeenCalledWith('ws-1', 'STORY.CREATED', { title: 't' });
    expect(events.markDelivered).toHaveBeenCalledWith('ev-1');
    expect(events.markFailed).not.toHaveBeenCalled();
  });

  it('投递失败走 markFailed（指数退避，不吞错）', async () => {
    const { service, events, marketplace } = makeService({
      anyInstalled: true,
      claim: [event('ev-2', 'SUPPORT', 'STATUS_CHANGED')],
      dispatchError: new Error('hook timeout'),
    });
    await service.tick();
    expect(marketplace.dispatchEvent).toHaveBeenCalledWith('ws-1', 'SUPPORT.STATUS_CHANGED', { title: 't' });
    expect(events.markFailed).toHaveBeenCalledWith('ev-2', 'hook timeout');
    expect(events.markDelivered).not.toHaveBeenCalled();
  });

  it('并发 tick 不会重复认领（单飞锁）', async () => {
    const { service, events } = makeService({ anyInstalled: true, claim: [] });
    (events.claimPending as jest.Mock).mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 30)),
    );
    const first = service.tick();
    const second = service.tick();
    await Promise.all([first, second]);
    expect(events.claimPending).toHaveBeenCalledTimes(1);
  });

  it('MARKETPLACE_EVENT_CONSUMER=false 时关闭消费者', async () => {
    process.env.MARKETPLACE_EVENT_CONSUMER = 'false';
    const { service, events } = makeService({ anyInstalled: true, claim: [event('ev-3', 'IDEA', 'CREATED')] });
    await service.tick();
    expect(events.claimPending).not.toHaveBeenCalled();
  });
});
