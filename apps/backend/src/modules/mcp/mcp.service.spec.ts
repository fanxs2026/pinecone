import { McpService, JsonRpcError, McpContext } from './mcp.service';

process.env.FIELD_ENCRYPTION_SECRET =
  process.env.FIELD_ENCRYPTION_SECRET || 'unit-test-field-encryption-secret-0123456789';

/**
 * MCP Server 回归（2026-12-05）。
 * 覆盖：协议初始化、工具清单、未知方法、scope、只读工具、写工具与权限降级。
 */
describe('McpService', () => {
  const ctx = (scopes: string[] = ['mcp']): McpContext => ({
    workspaceId: 'ws-1',
    actorId: 'u1',
    scopes,
  });

  const make = () => {
    const prisma: any = {
      workspaceMember: { findFirst: jest.fn().mockResolvedValue({ role: 'ADMIN' }) },
      story: { create: jest.fn(), findFirst: jest.fn() },
      feature: { findFirst: jest.fn(), create: jest.fn() },
      idea: { findFirst: jest.fn(), update: jest.fn() },
      support: { findFirst: jest.fn(), update: jest.fn() },
      workspace: { findUnique: jest.fn().mockResolvedValue({ slug: 'PIN' }) },
      $queryRaw: jest.fn().mockResolvedValue([{ seq: 1 }]),
    };
    const search = {
      globalSearch: jest.fn().mockResolvedValue({
        results: [{ entityType: 'STORY', id: 's1', code: 'PIN-T-1', title: '登录', status: 'OPEN' }],
      }),
    };
    const kb = {
      search: jest
        .fn()
        .mockResolvedValue([{ id: 'p1', title: '部署文档', slug: 'deploy', contentText: 'hello world' }]),
    };
    const events = { publish: jest.fn().mockResolvedValue(undefined) };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new McpService(prisma as never, search as never, kb as never, events as never, audit as never);
    return { svc, prisma, search, kb, events, audit };
  };

  const call = (svc: McpService, name: string, args: any, c = ctx()) =>
    svc.handle(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      c,
    );

  it('initialize：协商协议版本并声明 tools 能力', async () => {
    const { svc } = make();
    const r = await svc.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, ctx());
    expect(r.result.protocolVersion).toBe('2025-06-18');
    expect(r.result.capabilities.tools).toBeTruthy();
    expect(r.result.serverInfo.name).toBe('pinecone');
  });

  it('initialize：客户端旧版本在支持列表内则回显', async () => {
    const { svc } = make();
    const r = await svc.handle(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      ctx(),
    );
    expect(r.result.protocolVersion).toBe('2024-11-05');
  });

  it('tools/list：返回 5 个工具且带 inputSchema', async () => {
    const { svc } = make();
    const r = await svc.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx());
    expect(r.result.tools).toHaveLength(5);
    expect(r.result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(['search_entities', 'get_entity', 'search_kb', 'create_story', 'update_status']),
    );
    for (const t of r.result.tools) expect(t.inputSchema.type).toBe('object');
  });

  it('未知方法 → JSON-RPC -32601', async () => {
    const { svc } = make();
    await expect(
      svc.handle({ jsonrpc: '2.0', id: 3, method: 'unknown/method' }, ctx()),
    ).rejects.toBeInstanceOf(JsonRpcError);
  });

  it('notification 返回 null（HTTP 202）', async () => {
    const { svc } = make();
    const r = await svc.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx());
    expect(r).toBeNull();
  });

  it('缺少 mcp:write 时写工具返回 isError（不抛协议错误）', async () => {
    const { svc, prisma } = make();
    const r = await call(svc, 'create_story', { title: 'x' }, ctx(['mcp:read']));
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('mcp:write');
    expect(prisma.story.create).not.toHaveBeenCalled();
  });

  it('search_entities：走 SearchService 并截断 limit', async () => {
    const { svc, search } = make();
    const r = await call(svc, 'search_entities', { query: '登录', limit: 5 });
    expect(search.globalSearch).toHaveBeenCalledWith('ws-1', '登录', {
      userId: 'u1',
      role: 'ADMIN',
    });
    expect(r.result.isError).toBe(false);
    expect(r.result.content[0].text).toContain('PIN-T-1');
  });

  it('create_story：自动建「MCP 导入」功能并写审计', async () => {
    const { svc, prisma, audit } = make();
    prisma.feature.findFirst.mockResolvedValue(null);
    prisma.feature.create.mockResolvedValue({ id: 'f1', code: 'PIN-F-1' });
    prisma.story.create.mockResolvedValue({ id: 's1', code: 'PIN-T-2', title: '新任务', status: 'OPEN' });

    const r = await call(svc, 'create_story', { title: '新任务' }, ctx(['mcp:write']));
    expect(r.result.isError).toBe(false);
    expect(prisma.story.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ featureId: 'f1', title: '新任务', status: 'OPEN' }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'MCP_TOOL_CALL', targetType: 'STORY', targetId: 's1' }),
    );
  });

  it('update_status：非法状态被拒', async () => {
    const { svc } = make();
    const r = await call(svc, 'update_status', { type: 'STORY', id: 's1', status: 'WHATEVER' }, ctx(['mcp:write']));
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('非法');
  });

  it('update_status：VIEWER 不能写', async () => {
    const { svc, prisma } = make();
    prisma.workspaceMember.findFirst.mockResolvedValue({ role: 'VIEWER' });
    const r = await call(svc, 'update_status', { type: 'STORY', id: 's1', status: 'DONE' }, ctx(['mcp:write']));
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('VIEWER');
  });
});
