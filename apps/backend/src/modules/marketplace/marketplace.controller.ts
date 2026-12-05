import {
  Controller, Get, Post, Put, Delete, Param, Body, Query, UseGuards, Req, Res, StreamableFile,
  UploadedFile, UseInterceptors, HttpCode, HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes, ApiProduces } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WorkspaceRoleGuard } from '../../common/guards/workspace-role.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { MarketplaceService } from './marketplace.service';
import { ReportTemplatesService } from './report-templates.service';
import { KbExportService } from './kb-export.service';
import { JiraImportService } from './jira-import.service';
import type { Request, Response } from 'express';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function userIdOf(req: Request): string {
  const user = (req as unknown as { user?: { sub?: string; id?: string } }).user;
  return user?.sub || user?.id || '';
}

@ApiTags('marketplace')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, WorkspaceRoleGuard)
@Controller('workspaces/:wsId/marketplace')
export class MarketplaceController {
  constructor(
    private marketplaceService: MarketplaceService,
    private reportTemplates: ReportTemplatesService,
    private kbExport: KbExportService,
    private jiraImport: JiraImportService,
  ) {}

  // ---------------- 清单 / 安装 ----------------

  @Get('plugins')
  @Roles('VIEWER')
  @ApiOperation({ summary: 'I11 插件清单 + 当前工作区安装状态' })
  list(@Param('wsId') wsId: string) {
    return this.marketplaceService.list(wsId);
  }

  @Get('installed')
  @Roles('VIEWER')
  @ApiOperation({ summary: 'I11 已安装插件列表' })
  installed(@Param('wsId') wsId: string) {
    return this.marketplaceService.installed(wsId);
  }

  @Post('plugins/:pluginId/install')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'I11 安装插件' })
  install(@Param('wsId') wsId: string, @Param('pluginId') pluginId: string, @Req() req: Request) {
    return this.marketplaceService.install(wsId, pluginId, userIdOf(req));
  }

  @Delete('plugins/:pluginId')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'I11 卸载插件' })
  uninstall(@Param('wsId') wsId: string, @Param('pluginId') pluginId: string) {
    return this.marketplaceService.uninstall(wsId, pluginId);
  }

  // ---------------- 配置 / 试渲染 / 连通性测试 ----------------

  @Get('plugins/:pluginId/config')
  @Roles('ADMIN')
  @ApiOperation({ summary: '读取插件配置（密码字段脱敏）' })
  getConfig(@Param('wsId') wsId: string, @Param('pluginId') pluginId: string) {
    return this.marketplaceService.getConfig(wsId, pluginId);
  }

  @Put('plugins/:pluginId/config')
  @Roles('ADMIN')
  @ApiOperation({ summary: '保存插件配置（服务端按声明字段校验 + SSRF 校验）' })
  updateConfig(
    @Param('wsId') wsId: string,
    @Param('pluginId') pluginId: string,
    @Body() body: { config?: Record<string, unknown> } & Record<string, unknown>,
  ) {
    const payload = (body?.config ?? body ?? {}) as Record<string, unknown>;
    return this.marketplaceService.updateConfig(wsId, pluginId, payload);
  }

  @Post('plugins/:pluginId/preview')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN')
  @ApiOperation({ summary: '插件试渲染（模板预览，不出网）' })
  preview(@Param('wsId') wsId: string, @Param('pluginId') pluginId: string) {
    return this.marketplaceService.preview(wsId, pluginId);
  }

  @Post('plugins/:pluginId/test')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN')
  @ApiOperation({ summary: '插件连通性测试（合成事件真实投递）' })
  test(@Param('wsId') wsId: string, @Param('pluginId') pluginId: string) {
    return this.marketplaceService.test(wsId, pluginId);
  }

  // ---------------- 报表模板库插件 ----------------

  @Get('report-templates')
  @Roles('VIEWER')
  @ApiOperation({ summary: '报表模板清单（report-templates 插件）' })
  templates(@Param('wsId') wsId: string) {
    return this.reportTemplates.list(wsId);
  }

  @Post('report-templates/:templateId/render')
  @HttpCode(HttpStatus.OK)
  @Roles('VIEWER')
  @ApiOperation({ summary: '按模板渲染报表（Markdown）' })
  renderTemplate(
    @Param('wsId') wsId: string,
    @Param('templateId') templateId: string,
    @Body() body: { days?: number; releaseId?: string },
  ) {
    return this.reportTemplates.render(wsId, templateId, { days: body?.days, releaseId: body?.releaseId });
  }

  @Get('report-templates/:templateId/download')
  @Roles('VIEWER')
  @ApiOperation({ summary: '按模板导出 Word' })
  @ApiProduces(DOCX_MIME)
  async downloadTemplate(
    @Param('wsId') wsId: string,
    @Param('templateId') templateId: string,
    @Query('days') days: string,
    @Query('releaseId') releaseId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const file = await this.reportTemplates.download(wsId, templateId, {
      days: days ? Number(days) : undefined,
      releaseId: releaseId || undefined,
    });
    res.set({
      'Content-Type': DOCX_MIME,
      'Content-Disposition': `attachment; filename="report.docx"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    });
    return new StreamableFile(file.buffer);
  }

  // ---------------- 知识库 DOCX 导出插件 ----------------

  @Get('kb-spaces')
  @Roles('VIEWER')
  @ApiOperation({ summary: '知识库空间列表（导出对话框用）' })
  kbSpaces(@Param('wsId') wsId: string) {
    return this.kbExport.spaces(wsId);
  }

  @Get('kb-export')
  @Roles('VIEWER')
  @ApiOperation({ summary: '导出知识库空间为 Word' })
  @ApiProduces(DOCX_MIME)
  async kbExportDownload(
    @Param('wsId') wsId: string,
    @Query('spaceId') spaceId: string,
    @Query('includeContent') includeContent: string,
    @Query('includeArchived') includeArchived: string,
    @Res({ passthrough: true }) res: Response,
    @Req() req?: any,
  ) {
    const file = await this.kbExport.export(
      wsId,
      spaceId,
      {
        includeContent: includeContent !== 'false',
        includeArchived: includeArchived === 'true',
      },
      req?.workspaceMember?.role,
    );
    res.set({
      'Content-Type': DOCX_MIME,
      'Content-Disposition': `attachment; filename="kb-export.docx"; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      'X-Page-Count': String(file.pageCount),
    });
    return new StreamableFile(file.buffer);
  }

  // ---------------- Jira 导入器插件 ----------------

  @Get('jira/rules')
  @Roles('VIEWER')
  @ApiOperation({ summary: 'Jira 字段换算规则（插件产出）' })
  jiraRules(@Param('wsId') wsId: string) {
    return this.jiraImport.rules(wsId);
  }

  @Get('jira/jobs')
  @Roles('VIEWER')
  @ApiOperation({ summary: 'Jira 导入历史' })
  jiraJobs(@Param('wsId') wsId: string) {
    return this.jiraImport.list(wsId);
  }

  @Post('jira/preview')
  @Roles('MEMBER')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: '上传 Jira 导出文件并预览映射结果' })
  jiraPreview(
    @Param('wsId') wsId: string,
    @UploadedFile() file: { originalname: string; buffer: Buffer } | undefined,
    @Req() req: Request,
  ) {
    return this.jiraImport.preview(wsId, userIdOf(req), file);
  }

  @Post('jira/run')
  @Roles('MEMBER')
  @ApiOperation({ summary: '执行 Jira 导入（写入 Feature / Story / Support）' })
  jiraRun(
    @Param('wsId') wsId: string,
    @Body() body: { jobId: string; defaultFeatureId?: string },
    @Req() req: Request,
  ) {
    return this.jiraImport.run(wsId, body.jobId, userIdOf(req), { defaultFeatureId: body.defaultFeatureId });
  }
}
