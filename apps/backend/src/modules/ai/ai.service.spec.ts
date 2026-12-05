import { AiService } from './ai.service';
import { callLlm } from '../../common/llm';

jest.mock('../../common/llm', () => {
  const actual = jest.requireActual('../../common/llm');
  return { ...actual, callLlm: jest.fn() };
});

process.env.FIELD_ENCRYPTION_SECRET =
  process.env.FIELD_ENCRYPTION_SECRET || 'unit-test-field-encryption-secret-0123456789';

/**
 * 工作区统一问答（2026-12-05）。
 * 重点：实体 + KB 双召回、未配置 AI 的降级、全空时的明确提示。
 */
describe('AiService.askWorkspace', () => {
  const make = (configured = true) => {
    const prisma: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    const aiConfig = {
      getRunConfig: jest
        .fn()
        .mockResolvedValue(configured ? { apiKey: 'k', baseUrl: 'https://x', model: 'm' } : null),
    };
    const search = {
      globalSearch: jest.fn().mockResolvedValue({
        results: [
          { entityType: 'STORY', id: 's1', code: 'PIN-T-3', title: '登录超时', status: 'OPEN' },
        ],
      }),
    };
    const entityQuery = {
      run: jest.fn().mockResolvedValue({
        total: 2,
        items: [
          { entityType: 'STORY', id: 's1', code: 'PIN-T-3', title: '登录超时', status: 'OPEN', dueDate: '2026-12-01' },
          { entityType: 'SUPPORT', id: 'p1', code: 'PIN-S-2', title: '导出失败', status: 'IN_PROGRESS', dueDate: '2026-12-02' },
        ],
        warnings: [],
      }),
    };
    const svc = new AiService(
      prisma as never,
      aiConfig as never,
      search as never,
      entityQuery as never,
    );
    return { svc, prisma, aiConfig, search, entityQuery };
  };

  beforeEach(() => jest.clearAllMocks());

  it('召回实体后调用模型，返回引用', async () => {
    const { svc } = make(true);
    (callLlm as jest.Mock).mockResolvedValue({ ok: true, text: 'PIN-T-3 仍未完成' });

    const r = await svc.askWorkspace('ws-1', '登录问题修好了吗', 'ADMIN', 'u1');
    expect(r.source).toBe('llm');
    expect(r.answer).toContain('PIN-T-3');
    expect(r.entities).toHaveLength(1);
    expect(r.entities[0]).toMatchObject({ code: 'PIN-T-3', entityType: 'STORY' });
  });

  it('未配置 AI 时降级为检索结果（no-key），不调用模型', async () => {
    const { svc } = make(false);
    const r = await svc.askWorkspace('ws-1', '登录问题', 'ADMIN', 'u1');
    expect(r.source).toBe('no-key');
    expect(r.entities).toHaveLength(1);
    expect(callLlm).not.toHaveBeenCalled();
  });

  it('实体与知识库都为空时返回 empty', async () => {
    const { svc, search } = make(true);
    search.globalSearch.mockResolvedValue({ results: [] });
    const r = await svc.askWorkspace('ws-1', '完全无关的问题', 'ADMIN', 'u1');
    expect(r.source).toBe('empty');
    expect(r.entities).toEqual([]);
    expect(r.kb).toEqual([]);
  });

  it('模型调用失败时降级为 degraded，仍返回检索结果', async () => {
    const { svc } = make(true);
    (callLlm as jest.Mock).mockResolvedValue({ ok: false, reason: 'HTTP 502' });
    const r = await svc.askWorkspace('ws-1', '登录问题', 'ADMIN', 'u1');
    expect(r.source).toBe('degraded');
    expect(r.answer).toContain('HTTP 502');
    expect(r.entities).toHaveLength(1);
  });

  // ===== 结构化意图（2026-12-05）=====

  it('结构化问题：LLM 生成 filter → 走确定性查询，不回落到关键词', async () => {
    const { svc, entityQuery, search } = make(true);
    (callLlm as jest.Mock).mockResolvedValueOnce({
      ok: true,
      text: '{"state":"open","overdue":true,"assignee":"me"}',
    });

    const r = await svc.askWorkspace('ws-1', '我有哪些逾期任务', 'ADMIN', 'u1');

    expect(r.mode).toBe('query');
    expect(entityQuery.run).toHaveBeenCalledWith(
      'ws-1',
      expect.objectContaining({ state: 'open', overdue: true, assignee: 'me' }),
      { userId: 'u1', role: 'ADMIN' },
    );
    expect(search.globalSearch).not.toHaveBeenCalled();
    expect(r.filterSummary).toContain('逾期');
    expect(r.queryTotal).toBe(2);
  });

  it('结构化 filter 生成失败 → 降级到语义问答', async () => {
    const { svc, entityQuery } = make(true);
    (callLlm as jest.Mock)
      .mockResolvedValueOnce({ ok: false, reason: 'HTTP 500' }) // filter 生成失败
      .mockResolvedValueOnce({ ok: true, text: '按知识库回答' }); // 语义问答

    const r = await svc.askWorkspace('ws-1', '哪些任务逾期了', 'ADMIN', 'u1');
    expect(entityQuery.run).not.toHaveBeenCalled();
    expect(r.mode).toBe('qa');
  });

  it('结构化 filter 识别不出条件 → 不查全量，降级语义问答', async () => {
    const { svc, entityQuery } = make(true);
    (callLlm as jest.Mock)
      .mockResolvedValueOnce({ ok: true, text: '{}' })
      .mockResolvedValueOnce({ ok: true, text: '答案' });

    const r = await svc.askWorkspace('ws-1', '有多少任务涉及登录', 'ADMIN', 'u1');
    expect(entityQuery.run).not.toHaveBeenCalled();
    expect(r.mode).toBe('qa');
  });
});
