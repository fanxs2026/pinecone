import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { parseCsv } from '../../common/utils/csv-parse';
import { sanitizeCsvCell } from '../../common/utils/csv-sanitize';
import { withCodeRetry } from '../../common/code-generator';
import { executePluginFunction } from './plugin-runtime';
import { importJiraPlugin } from './plugins/import-jira.plugin';
import * as ExcelJS from 'exceljs';

const ENTITY_TYPE = 'JIRA';
const CHUNK = 200;
const MAX_ROWS = 5000;
const MAX_TITLE = 500;
const MAX_DESC = 50_000;

interface MappedIssue {
  entity?: 'FEATURE' | 'STORY' | 'SUPPORT';
  fields?: {
    title?: string;
    description?: string;
    status?: string;
    priority?: string;
    tags?: string[];
    type?: string;
    severity?: string;
    discoveryPhase?: string;
    kind?: string;
    storyPoints?: number;
  };
  parentKey?: string;
  externalKey?: string;
  tag?: string;
  skip?: string;
}

export interface JiraPreviewResult {
  jobId: string;
  columnHeaders: string[];
  rowCount: number;
  columns: { recognized: { column: string; field: string }[]; unknown: string[] };
  counts: { FEATURE: number; STORY: number; SUPPORT: number; skipped: number };
  samples: { row: number; entity?: string; title?: string; status?: string; skip?: string }[];
}

/**
 * Jira 导入器插件（import-jira）的宿主侧服务（2026-12-03）。
 * 宿主：解析 CSV/XLSX + 落库 ImportJob + 写实体；插件：列识别与字段/状态换算。
 */
@Injectable()
export class JiraImportService {
  private readonly logger = new Logger(JiraImportService.name);

  constructor(private prisma: PrismaService) {}

  private async isInstalled(workspaceId: string): Promise<boolean> {
    const row = await this.prisma.installedPlugin.findUnique({
      where: { workspaceId_pluginId: { workspaceId, pluginId: importJiraPlugin.id } },
      select: { id: true },
    });
    return !!row;
  }

  private async assertInstalled(workspaceId: string): Promise<void> {
    if (!(await this.isInstalled(workspaceId))) {
      throw new BadRequestException('插件未安装：Jira 导入器');
    }
  }

  /** 换算规则（插件产出，前端据此展示映射说明，避免双份维护） */
  async rules(workspaceId: string) {
    const rules = await executePluginFunction(importJiraPlugin.code, 'rules', {});
    return { installed: await this.isInstalled(workspaceId), rules };
  }

  private async parseFile(file: { originalname: string; buffer: Buffer }): Promise<string[][]> {
    const ext = file.originalname.split('.').pop()?.toLowerCase();
    if (ext === 'xlsx' || ext === 'xls') {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(file.buffer as unknown as ExcelJS.Buffer);
      const ws = wb.worksheets[0];
      if (!ws) throw new BadRequestException('XLSX 文件没有工作表');
      const rows: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row: ExcelJS.Row) => {
        const cells: string[] = [];
        row.eachCell({ includeEmpty: true }, (cell: ExcelJS.Cell) => {
          cells.push(cell.text?.trim() ?? '');
        });
        rows.push(cells);
      });
      return rows;
    }
    const text = file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    return parseCsv(text);
  }

  private async mapRows(rows: Record<string, string>[]): Promise<MappedIssue[]> {
    const out: MappedIssue[] = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const mapped =
        (await executePluginFunction<MappedIssue[]>(importJiraPlugin.code, 'mapIssues', { rows: chunk, defaultPriority: 'P3' })) ?? [];
      out.push(...mapped);
    }
    return out;
  }

  /** 上传 → 解析 → 预览（落 ImportJob，entityType=JIRA） */
  async preview(
    workspaceId: string,
    userId: string,
    file: { originalname: string; buffer: Buffer } | undefined,
  ): Promise<JiraPreviewResult> {
    await this.assertInstalled(workspaceId);
    if (!file || !file.buffer?.length) throw new BadRequestException('请上传 Jira 导出的 CSV 或 XLSX 文件');

    const rows = await this.parseFile(file);
    if (rows.length < 2) {
      throw new BadRequestException('文件需要包含表头行和至少一行数据');
    }
    const headers = rows[0].map((h) => sanitizeCsvCell(String(h ?? '').trim()));
    if (headers.some((h) => !h)) throw new BadRequestException('表头存在空列名');
    if (rows.length - 1 > MAX_ROWS) {
      throw new BadRequestException(`单次最多导入 ${MAX_ROWS} 行，请拆分文件`);
    }

    const objects = rows.slice(1).map((r) =>
      Object.fromEntries(headers.map((h, i) => [h, sanitizeCsvCell(String(r[i] ?? ''))])),
    );

    const columns =
      (await executePluginFunction<{ recognized: { column: string; field: string }[]; unknown: string[] }>(
        importJiraPlugin.code,
        'describe',
        { headers },
      )) ?? { recognized: [], unknown: headers };

    const mapped = await this.mapRows(objects);
    const counts = { FEATURE: 0, STORY: 0, SUPPORT: 0, skipped: 0 };
    mapped.forEach((m) => {
      if (m.skip || !m.entity) counts.skipped++;
      else counts[m.entity]++;
    });

    const job = await this.prisma.importJob.create({
      data: {
        workspaceId,
        entityType: ENTITY_TYPE,
        fileName: file.originalname,
        columnHeaders: headers,
        rowCount: objects.length,
        preview: objects as never,
        mapping: { counts, columns } as never,
        status: 'PREVIEW',
        createdById: userId,
      },
    });

    const samples = mapped.slice(0, 8).map((m, i) => ({
      row: i + 2,
      entity: m.entity,
      title: m.fields?.title,
      status: m.fields?.status,
      skip: m.skip,
    }));

    return {
      jobId: job.id,
      columnHeaders: headers,
      rowCount: objects.length,
      columns,
      counts,
      samples,
    };
  }

  /** 找/建默认承载功能（Story 必须有 featureId） */
  private async resolveDefaultFeature(workspaceId: string, userId: string, featureId?: string): Promise<string> {
    if (featureId) {
      const feature = await this.prisma.feature.findFirst({
        where: { id: featureId, workspaceId, deletedAt: null },
        select: { id: true },
      });
      if (!feature) throw new BadRequestException('指定的承载功能不存在');
      return feature.id;
    }
    const existing = await this.prisma.feature.findFirst({
      where: { workspaceId, deletedAt: null, title: 'Jira 导入' },
      select: { id: true },
    });
    if (existing) return existing.id;
    const created = await withCodeRetry(this.prisma, workspaceId, 'FEATURE', (code) =>
      this.prisma.feature.create({
        data: {
          workspaceId,
          code,
          title: 'Jira 导入',
          description: '由 Jira 导入器插件自动创建的承载功能：承接导入的 Story（Jira 侧未提供 Epic 归属时使用）',
          tags: ['jira-import'],
          createdById: userId,
        },
        select: { id: true },
      }),
    );
    return created.id;
  }

  /** 执行导入 */
  async run(
    workspaceId: string,
    jobId: string,
    userId: string,
    options: { defaultFeatureId?: string } = {},
  ) {
    await this.assertInstalled(workspaceId);
    const job = await this.prisma.importJob.findFirst({ where: { id: jobId, workspaceId, entityType: ENTITY_TYPE } });
    if (!job) throw new NotFoundException('导入任务不存在');
    if (job.status !== 'PREVIEW') throw new BadRequestException('该导入任务已执行过');

    const rows = (job.preview ?? []) as Record<string, string>[];
    if (!Array.isArray(rows) || rows.length === 0) throw new BadRequestException('导入任务没有可导入的数据');

    const mapped = await this.mapRows(rows);
    const defaultFeatureId = await this.resolveDefaultFeature(workspaceId, userId, options.defaultFeatureId);

    await this.prisma.importJob.update({ where: { id: jobId }, data: { status: 'RUNNING' } });

    const errors: { row: number; message: string }[] = [];
    const created: { FEATURE: number; STORY: number; SUPPORT: number } = { FEATURE: 0, STORY: 0, SUPPORT: 0 };
    let skipped = 0;

    // 已导入去重：Feature / Support 用 jira:<KEY> 标签；Story 无 tags 字段 → 用同名标题判重
    const tags = mapped.map((m) => m.tag).filter((t): t is string => !!t);
    const storyTitles = mapped
      .filter((m) => m.entity === 'STORY' && m.fields?.title)
      .map((m) => String(m.fields!.title).slice(0, MAX_TITLE));
    const [existingFeatures, existingSupports, existingStories] = await Promise.all([
      tags.length
        ? this.prisma.feature.findMany({ where: { workspaceId, tags: { hasSome: tags }, deletedAt: null }, select: { tags: true } })
        : Promise.resolve([] as { tags: string[] }[]),
      tags.length
        ? this.prisma.support.findMany({ where: { workspaceId, tags: { hasSome: tags }, deletedAt: null }, select: { tags: true } })
        : Promise.resolve([] as { tags: string[] }[]),
      storyTitles.length
        ? this.prisma.story.findMany({
            where: { workspaceId, deletedAt: null, title: { in: storyTitles } },
            select: { title: true },
          })
        : Promise.resolve([] as { title: string }[]),
    ]);
    const seenTags = new Set<string>();
    [...existingFeatures, ...existingSupports].forEach((r) => r.tags.forEach((t) => seenTags.add(t)));
    const seenTitles = new Set(existingStories.map((s) => s.title.toLowerCase()));

    // 外部键 → 已创建实体（用于父任务 / Epic 归属解析）
    const featureByKey = new Map<string, string>();
    const storyByKey = new Map<string, string>();
    const pendingParents: { storyId: string; parentKey: string }[] = [];

    const normalizeStoryStatus = (s?: string) => {
      const allowed = ['OPEN', 'IN_PROGRESS', 'REVIEW', 'DONE', 'BLOCKED'];
      return s && allowed.includes(s) ? s : 'OPEN';
    };
    const normalizeSupportStatus = (s?: string) => {
      if (s === 'DONE') return 'CLOSED';
      if (s === 'IN_PROGRESS' || s === 'REVIEW') return 'IN_REVIEW';
      return 'OPEN';
    };

    // 1) 先建 Epic（Feature），供 Story 挂载
    for (let i = 0; i < mapped.length; i++) {
      const rowNo = i + 2;
      const m = mapped[i];
      if (m.skip || m.entity !== 'FEATURE') continue;
      const f = m.fields ?? {};
      if (!f.title) {
        errors.push({ row: rowNo, message: '缺少标题' });
        continue;
      }
      if (m.tag && seenTags.has(m.tag)) {
        skipped++;
        continue;
      }
      try {
        const row = await withCodeRetry(this.prisma, workspaceId, 'FEATURE', (code) =>
          this.prisma.feature.create({
            data: {
              workspaceId,
              code,
              title: String(f.title).slice(0, MAX_TITLE),
              description: f.description ? String(f.description).slice(0, MAX_DESC) : undefined,
              status: normalizeStoryStatus(f.status),
              priority: f.priority && /^P[1-5]$/.test(f.priority) ? f.priority : 'P3',
              tags: (f.tags ?? []).slice(0, 20),
              createdById: userId,
            },
            select: { id: true },
          }),
        );
        created.FEATURE++;
        if (m.externalKey) featureByKey.set(m.externalKey, row.id);
        if (m.tag) seenTags.add(m.tag);
      } catch (e) {
        errors.push({ row: rowNo, message: (e as Error).message });
      }
    }

    // 2) 建 Story 与缺陷（Support）
    for (let i = 0; i < mapped.length; i++) {
      const rowNo = i + 2;
      const m = mapped[i];
      if (m.skip || !m.entity || m.entity === 'FEATURE') continue;
      const f = m.fields ?? {};
      if (!f.title) {
        errors.push({ row: rowNo, message: '缺少标题' });
        continue;
      }
      if (m.tag && seenTags.has(m.tag)) {
        skipped++;
        continue;
      }
      try {
        if (m.entity === 'SUPPORT') {
          await withCodeRetry(this.prisma, workspaceId, 'SUPPORT', (code) =>
            this.prisma.support.create({
              data: {
                workspaceId,
                code,
                title: String(f.title).slice(0, MAX_TITLE),
                description: f.description ? String(f.description).slice(0, MAX_DESC) : undefined,
                type: 'DEFECT',
                severity: f.severity ?? 'MINOR',
                discoveryPhase: f.discoveryPhase ?? 'PRODUCTION',
                status: normalizeSupportStatus(f.status),
                tags: (f.tags ?? []).slice(0, 20),
                createdById: userId,
              },
              select: { id: true },
            }),
          );
          created.SUPPORT++;
          if (m.tag) seenTags.add(m.tag);
          continue;
        }

        // Story：Epic 归属（父键命中本次导入的 Feature 或用默认承载功能）
        const storyTitle = String(f.title).slice(0, MAX_TITLE);
        if (seenTitles.has(storyTitle.toLowerCase())) {
          skipped++;
          continue;
        }
        const epicFeatureId = m.parentKey ? featureByKey.get(m.parentKey) : undefined;
        const story = await withCodeRetry(this.prisma, workspaceId, 'STORY', (code) =>
          this.prisma.story.create({
            data: {
              workspaceId,
              code,
              featureId: epicFeatureId ?? defaultFeatureId,
              title: storyTitle,
              description: f.description ? String(f.description).slice(0, MAX_DESC) : undefined,
              status: normalizeStoryStatus(f.status),
              priority: f.priority && /^P[1-5]$/.test(f.priority) ? f.priority : 'P3',
              kind: f.kind === 'DEFECT' || f.kind === 'CHORE' ? f.kind : 'FEATURE',
              storyPoints: typeof f.storyPoints === 'number' ? f.storyPoints : undefined,
              createdById: userId,
            },
            select: { id: true },
          }),
        );
        created.STORY++;
        seenTitles.add(storyTitle.toLowerCase());
        if (m.externalKey) storyByKey.set(m.externalKey, story.id);
        if (m.tag) seenTags.add(m.tag);
        // Sub-task 的父任务通常是 Story；Epic 已在上一步消化，这里只登记未解析的
        if (m.parentKey && !epicFeatureId) {
          pendingParents.push({ storyId: story.id, parentKey: m.parentKey });
        }
      } catch (e) {
        errors.push({ row: rowNo, message: (e as Error).message });
      }
    }

    // 3) 回填子任务父子关系（父任务可能在本批次中晚于子任务创建）
    let parentLinked = 0;
    let parentMissed = 0;
    for (const pending of pendingParents) {
      const parentId = storyByKey.get(pending.parentKey);
      if (!parentId) {
        parentMissed++;
        continue;
      }
      try {
        await this.prisma.story.update({ where: { id: pending.storyId }, data: { parentId } });
        parentLinked++;
      } catch (e) {
        errors.push({ row: 0, message: `父任务绑定失败：${(e as Error).message}` });
      }
    }

    const successCount = created.FEATURE + created.STORY + created.SUPPORT;
    const status = successCount === 0 && (errors.length > 0 || skipped > 0) ? 'FAILED' : errors.length > 0 ? 'PARTIAL' : 'COMPLETED';
    await this.prisma.importJob.update({
      where: { id: jobId },
      data: {
        status,
        successCount,
        failCount: errors.length,
        errors: errors as never,
        completedAt: new Date(),
        mapping: {
          ...(job.mapping as object),
          created,
          skipped,
          parentLinked,
          parentMissed,
        } as never,
      },
    });

    this.logger.log(
      `[jira-import] ${jobId}: F${created.FEATURE} S${created.STORY} D${created.SUPPORT} / skipped ${skipped} / errors ${errors.length} / parentLinked ${parentLinked}`,
    );

    return {
      jobId,
      status,
      successCount,
      failCount: errors.length,
      skipped,
      created,
      parentLinked,
      parentMissed,
      errors: errors.slice(0, 50),
    };
  }

  /** 历史导入任务列表（含 Jira 专用状态口径） */
  async list(workspaceId: string) {
    return this.prisma.importJob.findMany({
      where: { workspaceId, entityType: ENTITY_TYPE },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        fileName: true,
        rowCount: true,
        status: true,
        successCount: true,
        failCount: true,
        mapping: true,
        createdAt: true,
        completedAt: true,
      },
    });
  }
}
