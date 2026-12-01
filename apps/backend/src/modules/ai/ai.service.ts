import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '../../generated/client';
import { llmEnabled, callLlm, extractJson } from '../../common/llm';
import { AiConfigService } from './ai-config.service';

/** 模糊检索只扫正文前段：KB 内容上限 8MB，全量 ILIKE 会让 PG 扫爆（拼 context 也只取 3000 字） */
const KB_SEARCH_SCAN_CHARS = 20_000;

/**
 * AI 摘要 + 增强能力（聚类 / 洞察 / 周报 / 拆解 / 知识库问答）。
 *
 * 2026-12-01：从企业版移入社区版，配置从「实例级 env」改为「工作区级 BYO Endpoint」。
 * 每个入口先用 AiConfigService 取当前工作区生效配置；未配置时走模板/本地降级，绝不报错。
 * 安全：仅发送结构化聚合数据（无个人敏感明细），system prompt 固定，响应仅取文本。
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private prisma: PrismaService,
    private aiConfig: AiConfigService,
  ) {}

  // ===== 上下文收集 =====

  private async collectWorkspaceContext(workspaceId: string) {
    const [ideas, features, stories, supports, testCases, releases, members] = await Promise.all([
      this.prisma.idea.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.feature.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.story.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.support.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.testCase.count({ where: { workspaceId, deletedAt: null } }),
      this.prisma.release.count({ where: { workspaceId } }),
      this.prisma.workspaceMember.count({ where: { workspaceId } }),
    ]);
    const openIdeas = await this.prisma.idea.count({ where: { workspaceId, deletedAt: null, status: 'OPEN' } });
    const openSupports = await this.prisma.support.count({ where: { workspaceId, deletedAt: null, status: 'OPEN' } });
    const recentActivities = await this.prisma.activity.findMany({
      where: { workspaceId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      // 不关联 user.email——LLM 上下文仅用 userId，杜绝 PII 外送
      select: { userId: true, action: true, entityType: true, createdAt: true },
    });
    return { ideas, features, stories, supports, testCases, releases, members, openIdeas, openSupports, recentActivities };
  }

  private async collectReleaseContext(workspaceId: string, releaseId: string) {
    const release = await this.prisma.release.findFirst({ where: { id: releaseId, workspaceId } });
    if (!release) throw new BadRequestException('Release not found');
    const [stories, features, supports, testRuns] = await Promise.all([
      this.prisma.story.findMany({ where: { workspaceId, releaseId, deletedAt: null }, select: { title: true, status: true } }),
      this.prisma.feature.findMany({ where: { workspaceId, releaseId, deletedAt: null }, select: { title: true, status: true } }),
      this.prisma.support.findMany({ where: { workspaceId, releaseId, deletedAt: null }, select: { title: true, status: true, type: true } }),
      this.prisma.testRun.findMany({ where: { releaseId }, select: { status: true } }),
    ]);
    return { release, stories, features, supports, testRuns };
  }

  // ===== 摘要 =====

  async summarizeWorkspace(workspaceId: string) {
    const ctx = await this.collectWorkspaceContext(workspaceId);
    const payload = {
      counts: { ideas: ctx.ideas, features: ctx.features, stories: ctx.stories, supports: ctx.supports, testCases: ctx.testCases, releases: ctx.releases, members: ctx.members },
      open: { ideas: ctx.openIdeas, supports: ctx.openSupports },
      recentActivity: ctx.recentActivities.map((a) => `[${a.userId ?? 'unknown'}] ${a.action} ${a.entityType} ${a.createdAt.toISOString()}`),
    };

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        '你是 Pinecone 产品管理平台的工作区周报助手。根据提供的统计数据，用中文输出一段不超过 150 字的工作区概况，突出：整体规模、待处理事项、最近动态。不要编造数据。',
        JSON.stringify(payload),
        undefined,
        cfg,
      );
      if (res.ok) return { source: 'llm', summary: res.text };
    }
    return { source: 'template', summary: this.templateWorkspace(payload) };
  }

  async summarizeRelease(workspaceId: string, releaseId: string) {
    const { release, stories, features, supports, testRuns } = await this.collectReleaseContext(workspaceId, releaseId);
    const pass = testRuns.filter((r) => r.status === 'PASS').length;
    const fail = testRuns.filter((r) => r.status === 'FAIL').length;

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        '你是 Pinecone 发布周期评审助手。根据提供的发布周期数据，用中文输出一段不超过 150 字的发布健康度摘要，突出：范围规模、状态分布、测试进展、风险。不要编造数据。',
        JSON.stringify({
          release: { name: release.name, version: release.version, status: release.status, startDate: release.startDate, endDate: release.endDate },
          counts: { stories: stories.length, features: features.length, supports: supports.length, testRuns: testRuns.length },
          testSummary: { pass, fail, blocked: testRuns.length - pass - fail },
          storyStatuses: stories.reduce((acc: Record<string, number>, s) => { acc[s.status] = (acc[s.status] ?? 0) + 1; return acc; }, {}),
          defectTitles: supports.filter((s) => s.type === 'DEFECT').map((s) => s.title).slice(0, 10),
        }),
        undefined,
        cfg,
      );
      if (res.ok) return { source: 'llm', summary: res.text };
    }
    return { source: 'template', summary: this.templateRelease(release, stories, features, supports, { pass, fail, blocked: testRuns.length - pass - fail }) };
  }

  // ===== AI 拆解子任务 =====

  /**
   * 基于 Story 的描述/验收标准，AI 生成建议子任务标题列表。
   * 返回 { source, suggestions: string[] }——LLM 不可用时走本地启发式降级。
   */
  async decomposeStory(workspaceId: string, storyId: string) {
    const story = await this.prisma.story.findFirst({
      where: { id: storyId, workspaceId },
      include: { feature: { select: { title: true } } },
    });
    if (!story) throw new BadRequestException('Story not found');
    if (!story.title) throw new BadRequestException('Story has no title');

    const prompt = `请把以下需求任务拆解成可执行的子任务清单（每行一个，3-6 个，动词开头，简洁具体，不要编号）：
任务标题：${story.title}
所属功能：${story.feature?.title ?? '无'}
描述：${story.description ?? '无'}
验收标准：${story.acceptanceCriteria ?? '无'}`;

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        '你是研发任务拆解助手。把用户故事拆成最小可执行的子任务，每行一条，只输出任务清单本身，不要解释、不要编号、不要 markdown 列表符号。',
        prompt,
        undefined,
        cfg,
      );
      if (res.ok) {
        const suggestions = res.text
          .split('\n')
          .map((l) => l.replace(/^[-•*\d.)\s]+/, '').trim())
          .filter(Boolean)
          .slice(0, 8);
        if (suggestions.length >= 2) {
          return { source: 'llm', suggestions };
        }
      }
    }
    return { source: 'heuristic', suggestions: this.heuristicDecompose(story) };
  }

  /** 本地启发式降级：按验收标准/描述关键词拆段 */
  private heuristicDecompose(story: { title: string; description?: string | null; acceptanceCriteria?: string | null }) {
    const suggestions: string[] = [];
    const text = [story.description, story.acceptanceCriteria].filter(Boolean).join('\n');
    if (story.acceptanceCriteria) {
      const lines = story.acceptanceCriteria
        .split('\n')
        .map((l) => l.replace(/^[-•*\d.)\s]+/, '').trim())
        .filter((l) => l.length >= 4 && l.length <= 60)
        .slice(0, 4);
      suggestions.push(...lines);
    }
    if (text) {
      const firstSentence = text.replace(/\n+/g, ' ').split(/[。；;]|\n/).map((s) => s.trim()).find((s) => s.length >= 6);
      if (firstSentence) suggestions.push(firstSentence);
    }
    // 兜底默认动作
    const defaults = ['梳理实现方案', '编写单元测试', '补充文档与验收'];
    defaults.forEach((d) => {
      if (suggestions.length < 3) suggestions.push(d);
    });
    return suggestions.slice(0, 6);
  }

  // ===== 模板降级 =====

  private templateWorkspace(ctx: any) {
    return `工作区概况：当前共 ${ctx.counts.ideas} 个创意、${ctx.counts.features} 个功能、${ctx.counts.stories} 个任务、${ctx.counts.supports} 个缺陷/支持、${ctx.counts.testCases} 个测试用例，${ctx.counts.releases} 个发布周期，${ctx.counts.members} 位成员。待处理：${ctx.open.ideas} 个 OPEN 创意、${ctx.open.supports} 个 OPEN 缺陷/支持。最近动态 ${ctx.recentActivity.length} 条（在工作区设置 → AI 服务中配置后可生成 AI 总结）。`;
  }

  private templateRelease(release: any, stories: any[], features: any[], supports: any[], test: { pass: number; fail: number; blocked: number }) {
    const defects = supports.filter((s) => s.type === 'DEFECT').length;
    return `发布周期「${release.name}」：范围 ${stories.length} 个任务 / ${features.length} 个功能 / ${supports.length} 个缺陷支持（其中缺陷 ${defects} 个）。测试进展：${test.pass} 通过 / ${test.fail} 失败 / ${test.blocked} 阻塞。在工作区设置 → AI 服务中配置后可生成 AI 健康度总结。`;
  }

  // ===== 反馈主题自动聚类 =====

  /**
   * 对未归主题的反馈（Support/Idea）做语义聚类，产出「主题建议」。
   * 返回 { source: 'llm'|'heuristic'|'empty', suggestions: [{ title, summary, items: [{entityType, entityId}] }] }
   */
  async clusterThemes(workspaceId: string) {
    // 未归主题的实体（exclude 已关联 theme 的）
    const [themedSupports, themedIdeas] = await Promise.all([
      this.prisma.entityTheme.findMany({
        where: { workspaceId, entityType: 'SUPPORT' },
        select: { entityId: true },
      }),
      this.prisma.entityTheme.findMany({
        where: { workspaceId, entityType: 'IDEA' },
        select: { entityId: true },
      }),
    ]);
    const [supports, ideas] = await Promise.all([
      this.prisma.support.findMany({
        where: { workspaceId, deletedAt: null, id: { notIn: themedSupports.map((t) => t.entityId) } },
        select: { id: true, title: true, type: true },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
      this.prisma.idea.findMany({
        where: { workspaceId, deletedAt: null, id: { notIn: themedIdeas.map((t) => t.entityId) } },
        select: { id: true, title: true, category: true },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);
    const items = [
      ...supports.map((s) => ({ entityType: 'SUPPORT' as const, entityId: s.id, title: s.title, hint: s.type })),
      ...ideas.map((i) => ({ entityType: 'IDEA' as const, entityId: i.id, title: i.title, hint: i.category })),
    ];
    if (!items.length) return { source: 'empty', suggestions: [] };

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        `你是产品反馈聚类专家。把下列反馈条目聚合成 2-5 个主题（theme）。规则：
1. 每个条目必须且只能归入一个主题；2. 主题标题简短（≤20 字）、能概括该类反馈的共性诉求；
3. summary 用中文一句话说明该主题想解决的问题；4. items 用条目 id 引用。
只输出 JSON：{"themes":[{"title":"...","summary":"...","ids":["<id>",...]}]}`,
        JSON.stringify(items.map((i) => ({ id: i.entityId, type: i.entityType, title: i.title, hint: i.hint }))),
        { json: true, maxTokens: 800 },
        cfg,
      );
      if (res.ok) {
        const parsed = extractJson<{ themes?: { title?: string; summary?: string; ids?: string[] }[] }>(res.text);
        const validIds = new Set(items.map((i) => i.entityId));
        const suggestions = (parsed?.themes ?? [])
          .filter((t) => t?.title && Array.isArray(t.ids) && t.ids.length > 0)
          .map((t) => ({
            title: t.title!.slice(0, 40),
            summary: t.summary ?? '',
            items: items.filter((i) => t.ids!.includes(i.entityId) && validIds.has(i.entityId)),
          }))
          .filter((s) => s.items.length > 0)
          .slice(0, 8);
        if (suggestions.length > 0) return { source: 'llm', suggestions };
      }
    }
    // 本地启发式降级：按 type/category 分组
    const groups = new Map<string, typeof items>();
    for (const it of items) {
      const key = it.hint || (it.entityType === 'SUPPORT' ? '其他反馈' : '其他想法');
      const arr = groups.get(key) ?? [];
      arr.push(it);
      groups.set(key, arr);
    }
    const suggestions = [...groups.entries()]
      .map(([key, arr]) => ({
        title: `围绕「${key}」的反馈`,
        summary: `${arr.length} 条反馈：${arr.slice(0, 4).map((i) => i.title).join('；')}${arr.length > 4 ? ' 等' : ''}`,
        items: arr,
      }))
      .slice(0, 8);
    return { source: 'heuristic', suggestions };
  }

  // ===== 自动洞察（规则计算 + LLM 可选总述） =====

  /** 规则引擎：停滞项 / 发布逾期 / 积压想法 / 未关闭缺陷 */
  private async computeInsights(workspaceId: string) {
    const now = Date.now();
    const insights: { kind: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string; count: number }[] = [];

    const [staleStories, delayedReleases, staleIdeas, openDefects, failRuns, doneStories] = await Promise.all([
      this.prisma.story.findMany({
        where: { workspaceId, deletedAt: null, status: { notIn: ['DONE', 'CANCELED', 'CANCELLED'] } },
        select: { id: true, code: true, title: true, updatedAt: true },
      }),
      this.prisma.release.findMany({
        where: { workspaceId, endDate: { lt: new Date(now) }, status: { notIn: ['DONE', 'CLOSED'] } },
        select: { id: true, name: true, version: true, endDate: true },
      }),
      this.prisma.idea.findMany({
        where: { workspaceId, deletedAt: null, status: 'OPEN' },
        select: { id: true, code: true, title: true, updatedAt: true },
      }),
      this.prisma.support.findMany({
        where: { workspaceId, deletedAt: null, type: 'DEFECT', status: { notIn: ['DONE', 'CLOSED', 'RESOLVED'] } },
        select: { id: true, code: true, title: true },
      }),
      this.prisma.testRun.findMany({ where: { status: 'FAIL' }, select: { id: true, testCaseId: true } }),
      this.prisma.story.count({ where: { workspaceId, deletedAt: null, status: 'DONE' } }),
    ]);

    const stuck = staleStories.filter((s) => now - new Date(s.updatedAt).getTime() > 14 * 24 * 3600_000);
    if (stuck.length) {
      insights.push({
        kind: 'STALE_STORY', severity: 'high', count: stuck.length,
        title: `${stuck.length} 个任务停滞超过 14 天`,
        detail: stuck.slice(0, 5).map((s) => `${s.code ?? s.id.slice(0, 8)} ${s.title}`).join('；'),
      });
    }
    if (delayedReleases.length) {
      insights.push({
        kind: 'RELEASE_DELAY', severity: 'high', count: delayedReleases.length,
        title: `${delayedReleases.length} 个发布周期已逾期`,
        detail: delayedReleases.map((r) => `${r.name}${r.version ? `(${r.version})` : ''} 应于 ${r.endDate ? new Date(r.endDate).toISOString().slice(0, 10) : '?'} 完成`).join('；'),
      });
    }
    const staleIdeasList = staleIdeas.filter((i) => now - new Date(i.updatedAt).getTime() > 30 * 24 * 3600_000);
    if (staleIdeasList.length) {
      insights.push({
        kind: 'STALE_IDEA', severity: 'low', count: staleIdeasList.length,
        title: `${staleIdeasList.length} 个想法 30 天未更新`,
        detail: staleIdeasList.slice(0, 5).map((i) => `${i.code ?? i.id.slice(0, 8)} ${i.title}`).join('；'),
      });
    }
    if (openDefects.length) {
      insights.push({
        kind: 'OPEN_DEFECT', severity: 'medium', count: openDefects.length,
        title: `${openDefects.length} 个缺陷未关闭`,
        detail: openDefects.slice(0, 5).map((d) => `${d.code ?? d.id.slice(0, 8)} ${d.title}`).join('；'),
      });
    }
    if (failRuns.length) {
      insights.push({
        kind: 'TEST_FAIL', severity: 'high', count: failRuns.length,
        title: `${failRuns.length} 个测试运行失败`,
        detail: failRuns.slice(0, 5).map((r) => `测试用例 ${r.testCaseId.slice(0, 8)}`).join('；'),
      });
    }
    if (!insights.length) {
      insights.push({
        kind: 'ALL_GOOD', severity: 'low', count: 0,
        title: '一切正常',
        detail: `已完成 ${doneStories} 个任务，无停滞、无逾期、无未关缺陷。`,
      });
    }
    return { insights, doneStories };
  }

  /** 自动洞察：返回规则结果 + LLM 可选风险总述 */
  async insights(workspaceId: string) {
    const { insights, doneStories } = await this.computeInsights(workspaceId);
    let summary: string | null = null;
    let source: 'llm' | 'rules' = 'rules';
    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        '你是产品研发管理助手。基于以下工作区风险洞察（规则引擎产出），用中文写一段不超过 120 字的总体评述，点出最需要关注的风险与建议动作。若全部正常，说明工作区健康。不要编造数据。',
        JSON.stringify({ insights, doneStories }),
        undefined,
        cfg,
      );
      if (res.ok) {
        summary = res.text;
        source = 'llm';
      }
    }
    return { source, insights, summary, doneStories };
  }

  // ===== 自动周报（手动 + 每周一 cron） =====

  /** 聚合指定时间范围内的进展数据 */
  private async collectWeeklyContext(workspaceId: string, from: Date, to: Date) {
    const whereRange = { workspaceId, deletedAt: null, createdAt: { gte: from, lte: to } };
    const [newStories, newFeatures, newIdeas, newSupports, doneStories, activities] = await Promise.all([
      this.prisma.story.count({ where: whereRange }),
      this.prisma.feature.count({ where: whereRange }),
      this.prisma.idea.count({ where: whereRange }),
      this.prisma.support.count({ where: whereRange }),
      this.prisma.story.count({
        where: { workspaceId, deletedAt: null, status: 'DONE', updatedAt: { gte: from, lte: to } },
      }),
      this.prisma.activity.findMany({
        where: { workspaceId, createdAt: { gte: from, lte: to } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        // 2026-12-01 审计：不再 join user.email——上下文只用 userId，
        // 多查一次 PII 既无用处又扩大外送面（与 summarize 的 F-14 修复保持一致）
        select: { userId: true, action: true, entityType: true },
      }),
    ]);
    return { newStories, newFeatures, newIdeas, newSupports, doneStories, activities };
  }

  /** 生成周报。默认上周一 00:00 ~ 今天；降级为模板拼接。 */
  async weeklyReport(workspaceId: string, range?: { from?: string; to?: string }) {
    const now = new Date();
    let from: Date;
    if (range?.from) {
      from = new Date(range.from);
    } else {
      // 上周一
      const day = now.getDay() || 7;
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day + 1 - 7, 0, 0, 0);
    }
    const to = range?.to ? new Date(range.to) : now;
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
      throw new BadRequestException('Invalid date range');
    }

    const ctx = await this.collectWeeklyContext(workspaceId, from, to);
    const { insights } = await this.computeInsights(workspaceId);

    const payload = {
      period: { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) },
      progress: {
        newStories: ctx.newStories,
        newFeatures: ctx.newFeatures,
        newIdeas: ctx.newIdeas,
        newSupports: ctx.newSupports,
        doneStories: ctx.doneStories,
      },
      activityCount: ctx.activities.length,
      recentActivity: ctx.activities.slice(0, 8).map((a) => `[${a.userId ?? 'unknown'}] ${a.action} ${a.entityType}`),
      risks: insights.map((i) => i.title),
    };

    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (llmEnabled(cfg)) {
      const res = await callLlm(
        '你是 Pinecone 产品管理平台的周报撰写助手。根据提供的本周数据，用中文生成一份结构化的 Markdown 周报，包含：## 本周概览、## 进展（新增/完成）、## 风险与关注、## 建议。只输出周报正文，不要客套话。',
        JSON.stringify(payload),
        { maxTokens: 900 },
        cfg,
      );
      if (res.ok) return { source: 'llm', period: payload.period, report: res.text };
    }
    return { source: 'template', period: payload.period, report: this.templateWeeklyReport(payload) };
  }

  private templateWeeklyReport(ctx: any) {
    const riskLines = ctx.risks.length ? ctx.risks.map((r: string) => `- ${r}`).join('\n') : '- 无重大风险';
    return `## 本周概览（${ctx.period.from} ~ ${ctx.period.to}）\n\n**进展**：新增任务 ${ctx.progress.newStories} 个、功能 ${ctx.progress.newFeatures} 个、想法 ${ctx.progress.newIdeas} 个、反馈 ${ctx.progress.newSupports} 条；完成任务 ${ctx.progress.doneStories} 个。\n\n**活动**：本周共 ${ctx.activityCount} 条操作记录${ctx.recentActivity.length ? '（示例：' + ctx.recentActivity.slice(0, 3).join('；') + '）' : ''}。\n\n## 风险与关注\n${riskLines}\n\n## 建议\n- 在工作区设置 → AI 服务中配置后，可由 AI 生成更完整的周报。\n- 优先处理高风险项（如有）。`;
  }

  /** 每周一 08:00（Asia/Shanghai）自动生成上周周报（写日志；无独立存储，供运营侧查看） */
  @Cron('0 8 * * 1', { timeZone: 'Asia/Shanghai' })
  async autoWeeklyReport() {
    try {
      const workspaces = await this.prisma.workspace.findMany();
      for (const ws of workspaces) {
        const r = await this.weeklyReport(ws.id);
        this.logger.log(`[auto-weekly-report] ws=${ws.slug} ${r.period.from}~${r.period.to} source=${r.source} len=${r.report.length}`);
      }
    } catch (err: any) {
      this.logger.error(`auto weekly report failed: ${err?.message}`);
    }
  }

  // ===== 知识库 AI 问答 =====

  /**
   * 知识库 AI 问答：tsvector 检索 top N 页 → 拼 context → LLM 作答。
   * 返回 { source, answer?, sources }：
   * - source=llm      : LLM 正常作答，answer 含答案，sources 为引用来源
   * - source=no-key   : 工作区未配置 AI，answer 为提示文案，sources 仍为相关页面（兜底可用）
   * - source=degraded : LLM 调用失败，answer 为错误提示，sources 为相关页面
   * - source=empty    : 知识库无相关内容
   * 安全：仅发送 contentText（无 base64 内联图/附件），单页截断，system prompt 固定，响应仅取文本。
   * PRIVATE 页面按调用者 workspace 角色过滤（与 KB search 同口径）。
   */
  async askKb(workspaceId: string, question: string, role?: string) {
    if (!question?.trim()) throw new BadRequestException('Question is required');
    const pages = await this.searchKbPages(workspaceId, question.trim(), role, 5);
    const sources = pages.map((p: any) => ({
      pageId: p.id,
      title: p.title,
      slug: p.slug,
      excerpt: String(p.contentText ?? '').replace(/\s+/g, ' ').slice(0, 200),
    }));
    if (!pages.length) {
      return { source: 'empty', answer: '知识库中没有找到与问题相关的内容。', sources };
    }
    const cfg = await this.aiConfig.getRunConfig(workspaceId);
    if (!llmEnabled(cfg)) {
      return { source: 'no-key', answer: '当前工作区尚未配置 AI 服务，以下为知识库检索到的相关页面。', sources };
    }
    const context = pages
      .map((p: any, i: number) => `[页面${i + 1}]《${p.title}》\n${String(p.contentText ?? '').slice(0, 3000)}`)
      .join('\n\n');
    const res = await callLlm(
      '你是 Pinecone 产品管理平台的知识库问答助手。根据提供的知识库页面内容回答用户问题。规则：1. 只依据给定内容作答，不编造事实；2. 内容不足以回答时明确说明"知识库中没有足够信息"；3. 用中文简洁作答，可用 markdown 列表。',
      `用户问题：${question}\n\n知识库内容：\n${context}`,
      { maxTokens: 900 },
      cfg,
    );
    if (res.ok) return { source: 'llm', answer: res.text, sources };
    return { source: 'degraded', answer: `AI 调用失败（${res.reason ?? 'unknown'}），以下为知识库检索到的相关页面。`, sources };
  }

  /**
   * 中文检索的关键词切片。
   *
   * PostgreSQL 的 simple 分词器不做中文切词：整段连续汉字会成为一个 lexeme，
   * 文档里是 '创建发布周期'，用户问 '如何创建发布周期' → tsquery 永不相等，检索恒为空。
   * 这里把查询切成 2-gram（"如何/何创/创建/建发/...")，用 ILIKE 做兜底召回。
   */
  private buildSearchGrams(query: string): string[] {
    const cleaned = query.replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, ' ').trim();
    const grams = new Set<string>();
    for (const seg of cleaned.split(/\s+/)) {
      if (!seg) continue;
      if (seg.length <= 2) {
        grams.add(seg);
      } else {
        for (let i = 0; i < seg.length - 1 && grams.size < 24; i++) {
          grams.add(seg.slice(i, i + 2));
        }
      }
      if (grams.size >= 24) break;
    }
    return [...grams].slice(0, 24);
  }

  /**
   * 检索 KB 页面（与 knowledge-base.service.search 同口径，含 PRIVATE 角色过滤）。
   * 两段式：先精确（tsvector / 标题包含），不足时用 2-gram + ILIKE 模糊补齐，
   * 按命中 gram 数排序——解决中文分词失效导致 AI 问答永远"没找到相关内容"。
   */
  private async searchKbPages(workspaceId: string, query: string, role?: string, take = 5) {
    const like = `%${query}%`;
    const prefix = `${query}%`;
    // 参数化（Prisma.sql）杜绝注入；roleClause 动态拼接保证占位符与实际参数一致
    const roleClause = role
      ? Prisma.sql`AND ("visibility" <> 'PRIVATE' OR "allowedRoleIds" @> ARRAY[${role}]::text[])`
      : Prisma.sql`AND "visibility" <> 'PRIVATE'`;

    const exact = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT id, title, slug, "contentText"
      FROM "kb_pages"
      WHERE "workspaceId" = ${workspaceId} AND "deletedAt" IS NULL
        AND ("searchVector" @@ plainto_tsquery('simple', ${query}) OR title ILIKE ${like})
        ${roleClause}
      ORDER BY
        CASE WHEN title ILIKE ${prefix} THEN 0 ELSE 1 END,
        ts_rank("searchVector", plainto_tsquery('simple', ${query})) DESC,
        "updatedAt" DESC
      LIMIT ${take}
    `);
    if (exact.length >= take) return exact;

    const grams = this.buildSearchGrams(query);
    if (!grams.length) return exact;

    const patterns = grams.map((g) => `%${g}%`);
    const excludeClause = exact.length
      ? Prisma.sql`AND id NOT IN (${Prisma.join(exact.map((p) => p.id))})`
      : Prisma.empty;

    // 2026-12-01 审计修复 1：contentText 最长 8MB（KB 内容上限），24 个 ILIKE 裸扫全表
    // 最坏情况要匹配 8MB × 24 × 页数，会把 PG 拖死。检索只看前段就够（拼 context 也只取 3000 字）。
    const scanned = Prisma.sql`left("contentText", ${KB_SEARCH_SCAN_CHARS})`;

    // 2026-12-01 审计修复 2：只命中 1 个常见 2-gram（如「时间」）就算相关，会让无关问题也拿到引用。
    // 阈值按问题长度动态取 20%：短问题（len=6 → 1）不苛刻，长问题（len≥8 → 2）能滤掉单字偶合。
    // 注意别取更严的值——「访客有什么权限」这类问题文档只写到"访客""角色"，命中 1 个片段也是正确的。
    const minHits = Math.max(1, Math.round(grams.length * 0.2));
    const hitCount = Prisma.sql`(
      SELECT count(*) FROM unnest(ARRAY[${Prisma.join(patterns)}]::text[]) g
      WHERE ${scanned} ILIKE g
    )`;

    const fuzzy = await this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT id, title, slug, "contentText"
      FROM "kb_pages"
      WHERE "workspaceId" = ${workspaceId} AND "deletedAt" IS NULL
        AND ${scanned} ILIKE ANY(ARRAY[${Prisma.join(patterns)}]::text[])
        AND ${hitCount} >= ${minHits}
        ${roleClause}
        ${excludeClause}
      ORDER BY ${hitCount} DESC, "updatedAt" DESC
      LIMIT ${take - exact.length}
    `);

    return [...exact, ...fuzzy];
  }
}
