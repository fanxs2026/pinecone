import { executePluginFunction, executePluginHook, normalizePluginConfig } from './plugin-runtime';
import {
  webhookAdvancedPlugin,
  eventNotifierPlugin,
  reportTemplatesPlugin,
  kbDocxExportPlugin,
  importJiraPlugin,
  PLUGIN_REGISTRY,
} from './plugins';

/**
 * 5 个第一方插件的执行力回归（2026-12-03）。
 * 目的：确保清单里的插件不是占位——每个插件的沙箱函数都能产出真实结果。
 */

const baseCtx = {
  eventName: 'STORY.CREATED',
  action: 'CREATED',
  entityType: 'STORY',
  entityId: 'e-1',
  workspaceId: 'ws-1',
  workspaceName: '示例工作区',
  occurredAt: '2026-12-03T12:00:00.000Z',
  payload: { code: 'DEMO-T-7', title: '登录失败重试', status: 'OPEN', priority: 'P2', assigneeName: '张三' },
};

describe('插件注册表完整性', () => {
  it('5 个插件且每个都有可执行代码，无占位', () => {
    expect(PLUGIN_REGISTRY).toHaveLength(5);
    for (const plugin of PLUGIN_REGISTRY) {
      expect(plugin.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(plugin.description.length).toBeGreaterThan(10);
      expect(plugin.code.length).toBeGreaterThan(200);
      expect(plugin.hooks.length + (plugin.functions?.length ?? 0)).toBeGreaterThan(0);
    }
  });
});

describe('webhook-advanced（企微/钉钉/飞书模板）', () => {
  it('企微：返回 markdown 消息体并渲染变量', async () => {
    const spec = await executePluginHook(webhookAdvancedPlugin.code, 'onEvent', {
      ...baseCtx,
      config: { url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc', provider: 'wecom' },
    });
    expect(spec?.url).toContain('qyapi.weixin.qq.com');
    const body = JSON.parse(String(spec?.body));
    expect(body.msgtype).toBe('markdown');
    expect(body.markdown.content).toContain('DEMO-T-7');
    expect(body.markdown.content).toContain('登录失败重试');
    expect(body.markdown.content).toContain('示例工作区');
  });

  it('钉钉：填写加签密钥时返回 sign 规格（由宿主代签）', async () => {
    const spec = await executePluginHook(webhookAdvancedPlugin.code, 'onEvent', {
      ...baseCtx,
      config: { url: 'https://oapi.dingtalk.com/robot/send?access_token=t', provider: 'dingtalk', secret: 'SEC123' },
    });
    expect(spec?.sign).toEqual({ scheme: 'dingtalk', secret: 'SEC123' });
    expect(JSON.parse(String(spec?.body)).msgtype).toBe('markdown');
  });

  it('飞书：使用 msg_type=text 结构', async () => {
    const spec = await executePluginHook(webhookAdvancedPlugin.code, 'onEvent', {
      ...baseCtx,
      config: { url: 'https://open.feishu.cn/open-apis/bot/v2/hook/x', provider: 'feishu' },
    });
    expect(JSON.parse(String(spec?.body)).msg_type).toBe('text');
  });

  it('未配置 url 时钩子放弃投递（返回空）', async () => {
    const spec = await executePluginHook(webhookAdvancedPlugin.code, 'onEvent', { ...baseCtx, config: {} });
    expect(spec).toBeFalsy();
  });

  it('自定义模板 + 预览函数', async () => {
    const config = { url: 'https://example.com/hook', provider: 'generic', template: '[{{action}}] {{title}} 由 {{assigneeName}} 处理' };
    const spec = await executePluginHook(webhookAdvancedPlugin.code, 'onEvent', { ...baseCtx, config });
    expect(JSON.parse(String(spec?.body)).text).toBe('[CREATED] 登录失败重试 由 张三 处理');

    const preview = await executePluginFunction<{ text: string; variables: string[] }>(
      webhookAdvancedPlugin.code,
      'preview',
      { ...baseCtx, config },
    );
    expect(preview?.text).toContain('登录失败重试');
    expect(preview?.variables).toContain('statusLine');
  });
});

describe('event-notifier（事件过滤 + 请求规格）', () => {
  it('未命中过滤规则时不投递', async () => {
    const spec = await executePluginHook(eventNotifierPlugin.code, 'onEvent', {
      ...baseCtx,
      config: { url: 'https://example.com/events', events: 'IDEA.*' },
    });
    expect(spec).toBeFalsy();
  });

  it('通配命中时投递，并透传事件与 payload', async () => {
    const spec = await executePluginHook(eventNotifierPlugin.code, 'onEvent', {
      ...baseCtx,
      config: { url: 'https://example.com/events', events: 'STORY.*,*.STATUS_CHANGED', headers: '{"X-Token":"t1"}' },
    });
    expect(spec?.headers?.['X-Token']).toBe('t1');
    const body = JSON.parse(String(spec?.body));
    expect(body.event).toBe('STORY.CREATED');
    expect(body.payload.title).toBe('登录失败重试');
    expect(body.workspaceId).toBe('ws-1');
  });

  it('preview 报告是否命中', async () => {
    const preview = await executePluginFunction<{ matched: boolean; method: string }>(
      eventNotifierPlugin.code,
      'preview',
      { ...baseCtx, config: { url: 'https://example.com/e', events: 'SUPPORT.*' } },
    );
    expect(preview?.matched).toBe(false);
    expect(preview?.method).toBe('POST');
  });
});

describe('report-templates（三套预设报表）', () => {
  const data = {
    overview: {
      days: 30,
      sprintProgress: [
        { id: 's1', name: 'Sprint 24', status: 'COMPLETED', total: 10, done: 8, percent: 80 },
      ],
      testTrend: [],
      defectTrend: [
        { date: '12-01', created: 3, closed: 1 },
        { date: '12-02', created: 1, closed: 4 },
      ],
    },
    velocity: { window: 3, items: [{ id: 's1', name: 'Sprint 24', completedPoints: 21, completedCount: 8, avgPoints: 18.5 }], totals: { sprints: 1, points: 21, count: 8, avgPerSprint: 21 } },
    timeReports: { groupBy: 'person', items: [{ key: '张三', estimatedHours: 10, actualHours: 13, variance: 3 }], totals: { estimatedHours: 10, actualHours: 13 } },
    quality: {
      releases: [
        {
          id: 'r1', name: 'v1.2', version: '1.2.0', status: 'IN_PROGRESS',
          testStats: { total: 40, pass: 30, fail: 6, blocked: 2, untested: 2, passRate: 75 },
          defects: { total: 5, open: 2, severity: { CRITICAL: 1, MAJOR: 1, MINOR: 2, TRIVIAL: 1, UNLABELED: 0 }, testFound: 3, escaped: 2, escapeRate: 40, mttrHours: 12.5 },
        },
      ],
      selected: null,
    },
    coverage: {
      total: 20, covered: 12, coverageRate: 60,
      byRelease: [{ id: 'r1', name: 'v1.2', version: '1.2.0', total: 20, covered: 12, rate: 60 }],
      byType: [{ type: 'FEATURE', total: 15, covered: 10, rate: 66.67 }],
      uncovered: [{ id: 'u1', code: 'DEMO-T-3', title: '未覆盖任务', release: 'v1.2' }],
    },
    discovery: {
      topEntities: [{ type: 'IDEA', items: [{ id: 'i1', title: '批量导出', votes: 12 }] }],
      themes: [{ id: 't1', title: '导出能力', color: null, entityCount: 3, votes: 18 }],
      scoreDistribution: [{ model: 'RICE', count: 5, avg: 6.4, max: 9, min: 2, distribution: [] }],
      conversion: { total: 40, defectCount: 10, defectRate: 25, openDefects: 4, severity: { CRITICAL: 1, MAJOR: 2, MINOR: 5, TRIVIAL: 2, UNLABELED: 0 }, phases: { TEST: 6, PRODUCTION: 3, CUSTOMER: 1, UNLABELED: 0 } },
    },
  };

  it('清单返回 3 套模板', async () => {
    const templates = await executePluginFunction<{ id: string }[]>(reportTemplatesPlugin.code, 'getTemplates', {});
    expect(templates?.map((t) => t.id)).toEqual(['exec-digest', 'release-review', 'customer-feedback']);
  });

  it('执行摘要：包含迭代进度表与工时偏差', async () => {
    const result = await executePluginFunction<{ title: string; markdown: string }>(
      reportTemplatesPlugin.code,
      'renderReport',
      { templateId: 'exec-digest', workspaceName: '示例工作区', generatedAt: '2026-12-03T10:00:00.000Z', data },
    );
    expect(result?.title).toContain('执行摘要');
    const md = result?.markdown ?? '';
    expect(md).toContain('## 一、进展概览');
    expect(md).toContain('Sprint 24');
    expect(md).toContain('80%');
    expect(md).toContain('## 三、工时偏差');
    expect(md).toContain('| 张三 | 10 | 13 | 3 |');
  });

  it('发布评审：包含逃逸率与覆盖率', async () => {
    const result = await executePluginFunction<{ markdown: string }>(reportTemplatesPlugin.code, 'renderReport', {
      templateId: 'release-review',
      workspaceName: '示例工作区',
      data,
    });
    const md = result?.markdown ?? '';
    expect(md).toContain('发布评审报告');
    expect(md).toContain('40%');
    expect(md).toContain('覆盖率：60%');
    expect(md).toContain('DEMO-T-3');
  });

  it('客户反馈：包含 Top 榜与转化率', async () => {
    const result = await executePluginFunction<{ markdown: string }>(reportTemplatesPlugin.code, 'renderReport', {
      templateId: 'customer-feedback',
      workspaceName: '示例工作区',
      data,
    });
    const md = result?.markdown ?? '';
    expect(md).toContain('客户反馈汇总');
    expect(md).toContain('批量导出');
    expect(md).toContain('转化率：25%');
  });

  it('未知模板返回 null（不抛异常）', async () => {
    const result = await executePluginFunction(reportTemplatesPlugin.code, 'renderReport', { templateId: 'nope', data });
    expect(result).toBeNull();
  });
});

describe('kb-docx-export（页面树 → 稿件块）', () => {
  it('按层级生成目录与分级标题，正文切段并识别列表', async () => {
    const manuscript = await executePluginFunction<{
      title: string;
      pageCount: number;
      blocks: { type: string; text?: string; depth?: number }[];
    }>(kbDocxExportPlugin.code, 'buildManuscript', {
      space: { name: '产品手册', description: '内部知识库' },
      generatedAt: '2026-12-03T10:00:00.000Z',
      pages: [
        { id: 'p1', parentId: null, title: '快速开始', status: 'published', depth: 0, updatedAt: '2026-11-01T00:00:00.000Z', authorName: '张三', contentText: '第一段内容。\n\n- 步骤一\n- 步骤二' },
        { id: 'p2', parentId: 'p1', title: '安装', status: 'draft', depth: 1, updatedAt: '2026-11-02T00:00:00.000Z', authorName: '李四', contentText: '安装说明文字' },
        { id: 'p3', parentId: null, title: '已归档页', status: 'archived', depth: 0, contentText: 'x' },
      ],
    });
    expect(manuscript?.title).toBe('产品手册 知识库导出');
    expect(manuscript?.pageCount).toBe(2); // 归档页默认排除
    const types = (manuscript?.blocks ?? []).map((b) => b.type);
    expect(types[0]).toBe('title');
    expect(types).toContain('h1');
    expect(types).toContain('h2');
    expect(types.filter((t) => t === 'tocItem')).toHaveLength(2);
    expect(types).toContain('bullet');
    const toc = (manuscript?.blocks ?? []).filter((b) => b.type === 'tocItem');
    expect(toc[1].depth).toBe(1);
    expect(toc[1].text?.startsWith('    ')).toBe(true);
  });

  it('includeContent=false 时只出目录骨架', async () => {
    const manuscript = await executePluginFunction<{ blocks: { type: string }[] }>(
      kbDocxExportPlugin.code,
      'buildManuscript',
      {
        space: { name: 'S' },
        pages: [{ id: 'p1', title: 'A', status: 'published', depth: 0, contentText: '正文' }],
        options: { includeContent: false },
      },
    );
    const types = (manuscript?.blocks ?? []).map((b) => b.type);
    expect(types).not.toContain('p');
  });
});

describe('import-jira（Issue 类型 / 状态 / 优先级换算）', () => {
  const rows = [
    { 'Issue key': 'PAY-1', 'Issue Type': 'Epic', Summary: '支付重构', Status: 'In Progress', Priority: 'High', Labels: 'tech,pay' },
    { 'Issue key': 'PAY-2', 'Issue Type': 'Story', Summary: '支持退款', Status: 'To Do', Priority: 'Medium', 'Story Points': '5', Parent: 'PAY-1' },
    { 'Issue key': 'PAY-3', 'Issue Type': 'Sub-task', Summary: '退款接口', Status: 'Done', Priority: 'Highest', Parent: 'PAY-2' },
    { 'Issue key': 'PAY-4', 'Issue Type': 'Bug', Summary: '退款金额错误', Status: 'In Review', Priority: 'Highest', Labels: 'bug' },
    { 'Issue key': 'PAY-5', 'Issue Type': 'Task', Summary: '', Status: 'Open' },
  ];

  it('describe 识别列', async () => {
    const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const info = await executePluginFunction<{ recognized: { column: string; field: string }[]; unknown: string[] }>(
      importJiraPlugin.code,
      'describe',
      { headers },
    );
    const fields = (info?.recognized ?? []).map((r) => r.field);
    expect(fields).toEqual(expect.arrayContaining(['key', 'type', 'summary', 'status', 'priority', 'labels', 'parent', 'points']));
  });

  it('mapIssues 分流：Epic→Feature、Story→Story、Sub-task→Story(带父键)、Bug→Support', async () => {
    const mapped = await executePluginFunction<
      { entity?: string; fields?: Record<string, unknown>; parentKey?: string; skip?: string }[]
    >(importJiraPlugin.code, 'mapIssues', { rows });
    expect(mapped?.[0].entity).toBe('FEATURE');
    expect(mapped?.[0].fields?.status).toBe('IN_PROGRESS');
    expect(mapped?.[0].fields?.priority).toBe('P2');
    expect(mapped?.[0].fields?.tags).toEqual(['tech', 'pay', 'jira:PAY-1']);

    expect(mapped?.[1].entity).toBe('STORY');
    expect(mapped?.[1].fields?.status).toBe('OPEN');
    expect(mapped?.[1].fields?.storyPoints).toBe(5);
    expect(mapped?.[1].parentKey).toBe('PAY-1');

    expect(mapped?.[2].entity).toBe('STORY');
    expect(mapped?.[2].fields?.status).toBe('DONE');
    expect(mapped?.[2].parentKey).toBe('PAY-2');

    expect(mapped?.[3].entity).toBe('SUPPORT');
    expect(mapped?.[3].fields?.type).toBe('DEFECT');
    expect(mapped?.[3].fields?.severity).toBe('CRITICAL');

    expect(mapped?.[4].skip).toContain('Summary');
  });

  it('rules 暴露换算表供 UI 展示', async () => {
    const rules = await executePluginFunction<{ entityMap: unknown[]; statusMap: Record<string, string> }>(
      importJiraPlugin.code,
      'rules',
      {},
    );
    expect(rules?.entityMap).toHaveLength(4);
    expect(rules?.statusMap['in review']).toBe('REVIEW');
  });
});

describe('插件配置校验', () => {
  it('必填缺失 / 非法 URL / 非法枚举值被拒', () => {
    const fields = webhookAdvancedPlugin.configFields!;
    expect(() => normalizePluginConfig(fields, { provider: 'wecom' })).toThrow(/必填/);
    expect(() => normalizePluginConfig(fields, { url: 'ftp://x', provider: 'wecom' })).toThrow(/http/);
    expect(() => normalizePluginConfig(fields, { url: 'https://x.com/h', provider: 'teams' })).toThrow(/取值非法/);
    const ok = normalizePluginConfig(fields, { url: 'https://x.com/h', provider: 'wecom' });
    expect(ok).toEqual({ url: 'https://x.com/h', provider: 'wecom' });
  });
});
