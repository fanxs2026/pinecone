import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { VcsService } from './vcs.service';

// secret-cipher 需要派生密钥的环境变量；单测里给固定值，避免依赖 .env
process.env.FIELD_ENCRYPTION_SECRET =
  process.env.FIELD_ENCRYPTION_SECRET || 'unit-test-field-encryption-secret-0123456789';
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'unit-test-jwt-access-secret-0123456789';

/**
 * VCS 入站与关联回归（2026-12-05）。
 * 覆盖：编号解析、仓库名校验、平台识别、验签失败、push 关联写 link。
 */
describe('VcsService', () => {
  const make = () => {
    const prisma: any = {
      githubConfig: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      githubLink: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'link-1' }),
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      workspace: { findUnique: jest.fn().mockResolvedValue({ slug: 'PIN' }) },
      story: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
      idea: { findFirst: jest.fn() },
      feature: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
      support: { findFirst: jest.fn() },
    };
    const events = { publish: jest.fn().mockResolvedValue(undefined) };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    return { svc: new VcsService(prisma as never, events as never, audit as never), prisma, events, audit };
  };

  beforeEach(() => jest.clearAllMocks());

  it('解析实体编号：支持 I/F/T/S，忽略其他工作区前缀并去重', () => {
    const { svc } = make();
    const found = svc.parseEntityCodes('fix PIN-T-12 and pin-T-12, also OTH-I-3 and PIN-F-7', 'PIN');
    expect(found).toEqual([
      { entityType: 'STORY', code: 'PIN-T-12' },
      { entityType: 'FEATURE', code: 'PIN-F-7' },
    ]);
  });

  it('创建配置时拒绝非法仓库名', async () => {
    const { svc } = make();
    await expect(svc.create('ws-1', { repoFullName: 'not a repo' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('创建配置返回一次性 webhook secret 与回调地址', async () => {
    const { svc, prisma } = make();
    prisma.githubConfig.findFirst.mockResolvedValue(null);
    prisma.githubConfig.create.mockResolvedValue({
      id: 'cfg-1',
      provider: 'GITHUB',
      repoFullName: 'acme/app',
    });
    const r = await svc.create('ws-1', { repoFullName: 'https://github.com/acme/app.git' });
    expect(r.repoFullName).toBe('acme/app');
    expect(r.webhookSecret).toMatch(/^[0-9a-f]{32}$/);
    expect(r.webhookUrl).toBe('/api/workspaces/ws-1/vcs/webhook');
    expect(prisma.githubConfig.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ repoFullName: 'acme/app', provider: 'GITHUB' }),
      }),
    );
  });

  it('无平台请求头时安全忽略（received 但不处理）', async () => {
    const { svc } = make();
    const r = await svc.handleWebhook('ws-1', '{}', {});
    expect(r).toEqual({ received: true, matched: 0, event: '' });
  });

  it('GitHub 签名错误时拒绝', async () => {
    const { svc, prisma } = make();
    prisma.githubConfig.findFirst.mockResolvedValue({
      id: 'cfg-1',
      enabled: true,
      webhookSecret: 'plain-secret', // 解密失败走明文兼容
      provider: 'GITHUB',
    });
    const body = JSON.stringify({
      repository: { full_name: 'acme/app' },
      ref: 'refs/heads/main',
      commits: [{ id: 'abc', message: 'PIN-T-1' }],
    });
    await expect(
      svc.handleWebhook('ws-1', body, {
        'x-github-event': 'push',
        'x-hub-signature-256': 'sha256=deadbeef',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('push 命中实体编号时写入 link', async () => {
    const { svc, prisma } = make();
    prisma.githubConfig.findFirst.mockResolvedValue({
      id: 'cfg-1',
      enabled: true,
      webhookSecret: 'plain-secret',
      provider: 'GITHUB',
    });
    prisma.story.findFirst.mockResolvedValue({ id: 'story-1' });
    const body = JSON.stringify({
      repository: { full_name: 'acme/app' },
      ref: 'refs/heads/main',
      commits: [{ id: 'abc123', message: 'PIN-T-1 implement', url: 'https://x', author: 'dev' }],
    });
    const sig = 'sha256=' + createHmac('sha256', 'plain-secret').update(body).digest('hex');
    const r = await svc.handleWebhook('ws-1', body, {
      'x-github-event': 'push',
      'x-hub-signature-256': sig,
    });
    expect(r.matched).toBe(1);
    expect(prisma.githubLink.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          entityType: 'STORY',
          entityId: 'story-1',
          commitSha: 'abc123',
          githubType: 'COMMIT',
        }),
      }),
    );
  });
});
