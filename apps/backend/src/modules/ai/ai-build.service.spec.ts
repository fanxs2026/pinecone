import { BadRequestException } from '@nestjs/common';
import { AiBuildService } from './ai-build.service';
import { callLlm } from '../../common/llm';

jest.mock('../../common/llm', () => {
  const actual = jest.requireActual('../../common/llm');
  return { ...actual, callLlm: jest.fn() };
});

process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || 'unit-test-jwt-access-secret-0123456789';

/**
 * AI Build 回归（2026-12-05，决策 3）。
 * 重点：预览只生成不落库、非法项被过滤、凭据签名/过期/一次性、执行走正常写路径。
 */
describe('AiBuildService', () => {
  const make = (configured = true) => {
    const prisma: any = {
      feature: { findFirst: jest.fn(), create: jest.fn() },
      story: { create: jest.fn() },
      idea: { findFirst: jest.fn(), update: jest.fn() },
      support: { findFirst: jest.fn(), update: jest.fn() },
      workspace: { findUnique: jest.fn().mockResolvedValue({ slug: 'PIN' }) },
      $queryRaw: jest.fn().mockResolvedValue([{ seq: 1 }]),
    };
    const events = { publish: jest.fn().mockResolvedValue(undefined) };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const search = { globalSearch: jest.fn().mockResolvedValue({ results: [] }) };
    const aiConfig = {
      getRunConfig: jest.fn().mockResolvedValue(configured ? { apiKey: 'k', baseUrl: 'https://x', model: 'm' } : null),
    };
    const svc = new AiBuildService(
      prisma as never,
      events as never,
      audit as never,
      search as never,
      aiConfig as never,
    );
    return { svc, prisma, events, audit, search, aiConfig };
  };

  beforeEach(() => jest.clearAllMocks());

  it('未配置 AI 时预览直接返回 no-key，不调用模型', async () => {
    const { svc } = make(false);
    const r = await svc.preview('ws-1', '建一个任务', { id: 'u1', role: 'ADMIN' });
    expect(r.source).toBe('no-key');
    expect(r.actions).toEqual([]);
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('预览：过滤非法状态/未知操作，返回签名凭据', async () => {
    const { svc } = make();
    (callLlm as jest.Mock).mockResolvedValue({
      ok: true,
      text: JSON.stringify({
        actions: [
          { op: 'create_story', title: '回归测试' },
          { op: 'update_status', entityType: 'STORY', entityCode: 'PIN-T-3', status: 'DONE' },
          { op: 'update_status', entityType: 'STORY', entityCode: 'PIN-T-4', status: 'NOT_A_STATUS' },
          { op: 'delete_everything' },
        ],
      }),
    });

    const r = await svc.preview('ws-1', '把 PIN-T-3 改成 DONE 并建个回归任务', {
      id: 'u1',
      role: 'ADMIN',
    });

    expect(r.source).toBe('llm');
    expect(r.actions).toHaveLength(2);
    expect(r.warnings.length).toBeGreaterThanOrEqual(2);
    expect(r.previewToken).toContain('.');
  });

  it('执行：签名被篡改时拒绝', async () => {
    const { svc } = make();
    await expect(
      svc.execute('ws-1', 'eyJhIjoxfQ.deadbeef', { id: 'u1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('执行：create_story 走编号生成与审计', async () => {
    const { svc, prisma, events, audit } = make();
    prisma.feature.findFirst.mockResolvedValue(null);
    prisma.feature.create.mockResolvedValue({ id: 'f1', code: 'PIN-F-1' });
    prisma.story.create.mockResolvedValue({ id: 's1', code: 'PIN-T-9', title: '回归测试' });

    const payload = {
      workspaceId: 'ws-1',
      userId: 'u1',
      exp: Date.now() + 60_000,
      jti: 'jti-1',
      actions: [{ op: 'create_story', title: '回归测试' }],
    };
    const token = (svc as any).sign(payload);

    const r = await svc.execute('ws-1', token, { id: 'u1' });
    expect(r.summary).toEqual({ total: 1, succeeded: 1, failed: 0 });
    expect(prisma.story.create).toHaveBeenCalled();
    expect(events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'STORY', action: 'CREATED' }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AI_BUILD_EXECUTE', targetId: 'ws-1' }),
    );
  });

  it('执行：同一凭据只能用一次', async () => {
    const { svc, prisma } = make();
    prisma.feature.findFirst.mockResolvedValue({ id: 'f1', code: 'PIN-F-1' });
    prisma.story.create.mockResolvedValue({ id: 's1', code: 'PIN-T-10', title: 'x' });

    const payload = {
      workspaceId: 'ws-1',
      userId: 'u1',
      exp: Date.now() + 60_000,
      jti: 'jti-2',
      actions: [{ op: 'create_story', title: 'x' }],
    };
    const token = (svc as any).sign(payload);

    await svc.execute('ws-1', token, { id: 'u1' });
    await expect(svc.execute('ws-1', token, { id: 'u1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('执行：过期凭据被拒', async () => {
    const { svc } = make();
    const token = (svc as any).sign({
      workspaceId: 'ws-1',
      userId: 'u1',
      exp: Date.now() - 1000,
      jti: 'jti-3',
      actions: [],
    });
    await expect(svc.execute('ws-1', token, { id: 'u1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
