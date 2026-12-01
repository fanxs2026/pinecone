import { Controller, Get, Post, Put, Body, Param, UseGuards, Req, BadRequestException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  IsDateString,
  MinLength,
  MaxLength,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WorkspaceRoleGuard } from '../../common/guards/workspace-role.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AiService } from './ai.service';
import { AiConfigService } from './ai-config.service';

export class SummarizeDto {
  @ApiProperty({ enum: ['WORKSPACE', 'RELEASE'] })
  @IsIn(['WORKSPACE', 'RELEASE'])
  scope!: 'WORKSPACE' | 'RELEASE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  releaseId?: string;
}

export class WeeklyReportDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class KbAskDto {
  @ApiProperty({ description: '用户问题（知识库问答）' })
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  question!: string;
}

export class DecomposeStoryDto {
  @ApiProperty({ description: '要拆解的任务 ID' })
  @IsUUID()
  storyId!: string;
}

/** 工作区级 AI（BYO Endpoint）配置写入。apiKey 留空 = 保留已存 key */
export class UpdateAiConfigDto {
  @ApiPropertyOptional({ description: 'OpenAI 兼容端点，如 https://api.deepseek.com/v1' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  baseUrl?: string;

  @ApiPropertyOptional({ description: '模型名，如 deepseek-chat / gpt-4o-mini' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  @ApiPropertyOptional({ description: 'API Key（留空表示不修改已保存的 key）' })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  apiKey?: string;

  @ApiPropertyOptional({ description: '显式清除已保存的 key（回退到实例级 .env 配置）' })
  @IsOptional()
  @IsBoolean()
  clearApiKey?: boolean;

  @ApiPropertyOptional({ description: '关闭后该工作区的 AI 调用全部走降级路径' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 连通性测试：可传入尚未保存的 baseUrl/model/apiKey */
export class TestAiConfigDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  baseUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  model?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  apiKey?: string;
}

@ApiTags('AI')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
// 2026-12-01 审计：AI 调用会消耗用户自己的额度且单次可达数秒，全局限流（100/min）太宽。
// 类级 20/min 兜底，个别重端点再单独收紧。
@Throttle({ default: { limit: 20, ttl: 60_000 } })
@Controller('workspaces/:wsId/ai')
export class AiController {
  constructor(
    private service: AiService,
    private aiConfig: AiConfigService,
  ) {}

  // ===== 工作区 AI 配置（BYO Endpoint）=====

  @Get('config')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @ApiOperation({ summary: '读取工作区 AI 配置（key 掩码，永不回显明文）' })
  getConfig(@Param('wsId') wsId: string) {
    return this.aiConfig.getView(wsId);
  }

  @Put('config')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '保存工作区 AI 配置（ADMIN；baseUrl 过 SSRF 校验）' })
  saveConfig(@Param('wsId') wsId: string, @Body() dto: UpdateAiConfigDto, @Req() req: any) {
    return this.aiConfig.saveConfig(wsId, dto, req.user.id);
  }

  @Post('config/test')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('ADMIN')
  @ApiOperation({ summary: '测试 AI 连通性（可用未保存的值）' })
  testConfig(@Param('wsId') wsId: string, @Body() dto: TestAiConfigDto) {
    return this.aiConfig.testConfig(wsId, dto);
  }

  // ===== AI 能力 =====

  @Post('summarize')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @ApiOperation({ summary: 'AI 摘要（工作区或发布周期）；未配置 AI 时走模板' })
  summarize(@Param('wsId') wsId: string, @Body() dto: SummarizeDto) {
    if (dto.scope === 'RELEASE') {
      if (!dto.releaseId) throw new BadRequestException('releaseId is required for RELEASE scope');
      return this.service.summarizeRelease(wsId, dto.releaseId);
    }
    return this.service.summarizeWorkspace(wsId);
  }

  @Post('decompose-story')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('MEMBER')
  @ApiOperation({ summary: 'AI 拆解子任务：基于 Story 描述生成建议子任务标题（LLM 或本地启发式）' })
  decomposeStory(@Param('wsId') wsId: string, @Body() dto: DecomposeStoryDto) {
    return this.service.decomposeStory(wsId, dto.storyId);
  }

  @Post('cluster-themes')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('MEMBER')
  // 一次要扫描 60 条反馈并让模型聚类，成本较高
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'AI 反馈主题聚类：未归主题的 Support/Idea 聚合成主题建议（LLM 或按类型启发式）' })
  clusterThemes(@Param('wsId') wsId: string) {
    return this.service.clusterThemes(wsId);
  }

  @Post('insights')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @ApiOperation({ summary: '自动洞察：停滞任务/发布逾期/缺陷积压/测试失败（规则引擎 + LLM 可选总述）' })
  insights(@Param('wsId') wsId: string) {
    return this.service.insights(wsId);
  }

  @Post('weekly-report')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  // 周报要聚合全工作区数据 + 长文本生成，比其他端点更重
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: '自动周报：聚合周期进展 + 风险，LLM 生成 Markdown（未配置走模板）' })
  weeklyReport(@Param('wsId') wsId: string, @Body() dto: WeeklyReportDto) {
    return this.service.weeklyReport(wsId, { from: dto.from, to: dto.to });
  }

  @Post('kb-ask')
  @UseGuards(WorkspaceRoleGuard)
  @Roles('VIEWER')
  @ApiOperation({ summary: '知识库 AI 问答：tsvector 检索 top 页 + LLM 作答（未配置返回相关页面；PRIVATE 页按角色过滤）' })
  kbAsk(@Param('wsId') wsId: string, @Body() dto: KbAskDto, @Req() req: any) {
    return this.service.askKb(wsId, dto.question, req?.workspaceMember?.role);
  }
}
