import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { SlackService } from './slack.service';

process.env.FIELD_ENCRYPTION_SECRET =
  process.env.FIELD_ENCRYPTION_SECRET || 'unit-test-field-encryption-secret-0123456789';

/**
 * Slack 集成回归（2026-12-05）。
 * 覆盖：签名校验（含时间窗）、命令鉴权、create 命令落库、出站无频道跳过。
 */
describe('SlackService', () => {
  const SECRET = 'slack-signing-secret';

  const make = () => {
    const prisma: any = {
      slackConnection: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      feature: { findFirst: jest.fn(), create: jest.fn() },
      story: { create: jest.fn() },
      workspace: { findUnique: jest.fn().mockResolvedValue({ slug: 'PIN' }) },
      $queryRaw: jest.fn().mockResolvedValue([{ seq: 1 }]),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    return { svc: new SlackService(prisma as never, audit as never), prisma, audit };
  };

  const sign = (body: string, ts: number, secret = SECRET) =>
    'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex');

  beforeEach(() => {
    process.env.SLACK_SIGNING_SECRET = SECRET;
    jest.clearAllMocks();
  });

  it('签名有效且时间窗内 → 通过', () => {
    const { svc } = make();
    const body = 'team_id=T1&text=help';
    const ts = Math.floor(Date.now() / 1000);
    expect(svc.verifySignature(body, String(ts), sign(body, ts), SECRET)).toBe(true);
  });

  it('签名错误或超过 5 分钟 → 拒绝', () => {
    const { svc } = make();
    const body = 'team_id=T1&text=help';
    const now = Math.floor(Date.now() / 1000);
    expect(svc.verifySignature(body, String(now), sign(body, now, 'other'), SECRET)).toBe(false);
    expect(svc.verifySignature(body, String(now - 301), sign(body, now - 301), SECRET)).toBe(false);
  });

  it('未绑定工作区时命令返回提示，不落库', async () => {
    const { svc, prisma } = make();
    prisma.slackConnection.findFirst.mockResolvedValue(null);
    const body = 'team_id=T9&text=create%20hello';
    const ts = Math.floor(Date.now() / 1000);
    const r = await svc.handleCommand(body, {
      'x-slack-request-timestamp': String(ts),
      'x-slack-signature': sign(body, ts),
    });
    expect(r.response_type).toBe('ephemeral');
    expect(r.text).toContain('尚未绑定');
    expect(prisma.story.create).not.toHaveBeenCalled();
  });

  it('签名错误时拒绝（400）', async () => {
    const { svc, prisma } = make();
    prisma.slackConnection.findFirst.mockResolvedValue({
      id: 'c1',
      workspaceId: 'ws-1',
      createdById: 'u1',
      signingSecretEnc: null,
      enabled: true,
    });
    const body = 'team_id=T1&text=help';
    await expect(
      svc.handleCommand(body, {
        'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-slack-signature': 'v0=deadbeef',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create 命令自动建「Slack 导入」功能并创建任务', async () => {
    const { svc, prisma } = make();
    prisma.slackConnection.findFirst.mockResolvedValue({
      id: 'c1',
      workspaceId: 'ws-1',
      createdById: 'u1',
      signingSecretEnc: null,
      enabled: true,
    });
    prisma.feature.findFirst.mockResolvedValue(null);
    prisma.feature.create.mockResolvedValue({ id: 'f1' });
    prisma.story.create.mockResolvedValue({ id: 's1', code: 'PIN-T-1', title: '修登录' });

    const body = 'team_id=T1&text=create%20%E4%BF%AE%E7%99%BB%E5%BD%95';
    const ts = Math.floor(Date.now() / 1000);
    const r = await svc.handleCommand(body, {
      'x-slack-request-timestamp': String(ts),
      'x-slack-signature': sign(body, ts),
    });

    expect(r.text).toContain('PIN-T-1');
    expect(prisma.feature.create).toHaveBeenCalled();
    expect(prisma.story.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ featureId: 'f1', title: '修登录', status: 'OPEN' }),
      }),
    );
  });

  it('出站：未配置默认频道时直接跳过', async () => {
    const { svc, prisma } = make();
    prisma.slackConnection.findUnique.mockResolvedValue({
      enabled: true,
      defaultChannelId: null,
      botTokenEnc: 'x',
    });
    const spy = jest.spyOn(global, 'fetch' as never).mockResolvedValue({} as never);
    await svc.notifyEntityEvent({
      workspaceId: 'ws-1',
      entityType: 'STORY',
      entityId: 's1',
      action: 'STATUS_CHANGED',
      payload: { code: 'PIN-T-1', from: 'OPEN', to: 'DONE' },
    });
    expect(spy).not.toHaveBeenCalled();
  });
});
