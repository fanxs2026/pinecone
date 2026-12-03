import { Module } from '@nestjs/common';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceService } from './marketplace.service';
import { PluginEventDispatcherService } from './plugin-event-dispatcher.service';
import { ReportTemplatesService } from './report-templates.service';
import { KbExportService } from './kb-export.service';
import { JiraImportService } from './jira-import.service';
import { ReportsModule } from '../reports/reports.module';

/**
 * I11 插件市场 + G11 插件 SDK（2026-12-03：5 个插件全部落地）。
 * ReportsModule 供 report-templates 插件复用既有报表口径（不重复造统计）。
 */
@Module({
  imports: [ReportsModule],
  controllers: [MarketplaceController],
  providers: [
    MarketplaceService,
    PluginEventDispatcherService,
    ReportTemplatesService,
    KbExportService,
    JiraImportService,
  ],
  exports: [MarketplaceService],
})
export class MarketplaceModule {}
