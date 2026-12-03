import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ReportsService } from '../reports/reports.service';
import { executePluginFunction } from './plugin-runtime';
import { reportTemplatesPlugin } from './plugins/report-templates.plugin';
import { markdownToBlocks } from './markdown';
import { buildDocx } from './docx';

export interface ReportRenderOptions {
  days?: number;
  releaseId?: string;
}

export interface RenderedReport {
  title: string;
  templateId: string;
  templateName: string;
  markdown: string;
}

/**
 * 报表模板库插件（report-templates）的宿主侧服务（2026-12-03）。
 *
 * 分工：数据聚合走既有 ReportsService（口径唯一来源），排版与指标说明在插件沙箱内完成，
 * 这里只做「取数 → 调插件 → 导出 DOCX」的编排。
 */
@Injectable()
export class ReportTemplatesService {
  constructor(
    private prisma: PrismaService,
    private reports: ReportsService,
  ) {}

  private async isInstalled(workspaceId: string): Promise<boolean> {
    const row = await this.prisma.installedPlugin.findUnique({
      where: { workspaceId_pluginId: { workspaceId, pluginId: reportTemplatesPlugin.id } },
      select: { id: true },
    });
    return !!row;
  }

  private async assertInstalled(workspaceId: string): Promise<void> {
    if (!(await this.isInstalled(workspaceId))) {
      throw new ForbiddenException('插件未安装：报表模板库');
    }
  }

  /** 模板清单（插件沙箱产出；未安装也可见，但标记 installed=false） */
  async list(workspaceId: string) {
    const templates =
      (await executePluginFunction<{ id: string; name: string; description: string; sections: string[] }[]>(
        reportTemplatesPlugin.code,
        'getTemplates',
        {},
      )) ?? [];
    return { installed: await this.isInstalled(workspaceId), templates };
  }

  private async collectData(workspaceId: string, templateId: string, opts: ReportRenderOptions) {
    const days = Number.isFinite(opts.days) && (opts.days as number) > 0 ? Math.min(365, Math.floor(opts.days as number)) : 30;
    switch (templateId) {
      case 'exec-digest': {
        const [overview, velocity, timeReports] = await Promise.all([
          this.reports.overview(workspaceId, days),
          this.reports.velocity(workspaceId, 3),
          this.reports.timeReports(workspaceId, 'person', days),
        ]);
        return { overview, velocity, timeReports };
      }
      case 'release-review': {
        const [quality, coverage] = await Promise.all([
          this.reports.qualityReports(workspaceId, opts.releaseId),
          this.reports.coverageReport(workspaceId, opts.releaseId),
        ]);
        return { quality, coverage };
      }
      case 'customer-feedback':
        return { discovery: await this.reports.discoveryReports(workspaceId) };
      default:
        throw new NotFoundException(`未知报表模板：${templateId}`);
    }
  }

  /** 渲染为 Markdown（前端预览 / 复制） */
  async render(workspaceId: string, templateId: string, opts: ReportRenderOptions = {}): Promise<RenderedReport> {
    await this.assertInstalled(workspaceId);
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { name: true },
    });
    const data = await this.collectData(workspaceId, templateId, opts);
    const result = await executePluginFunction<RenderedReport>(reportTemplatesPlugin.code, 'renderReport', {
      templateId,
      workspaceName: workspace?.name ?? '',
      generatedAt: new Date().toISOString(),
      data,
    });
    if (!result?.markdown) throw new NotFoundException(`未知报表模板：${templateId}`);
    return result;
  }

  /** 渲染并导出 Word（.docx） */
  async download(
    workspaceId: string,
    templateId: string,
    opts: ReportRenderOptions = {},
  ): Promise<{ buffer: Buffer; filename: string; title: string }> {
    const rendered = await this.render(workspaceId, templateId, opts);
    const buffer = buildDocx(markdownToBlocks(rendered.markdown));
    const safe = rendered.title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'report';
    const stamp = new Date().toISOString().slice(0, 10);
    return { buffer, filename: `${safe}-${stamp}.docx`, title: rendered.title };
  }
}
