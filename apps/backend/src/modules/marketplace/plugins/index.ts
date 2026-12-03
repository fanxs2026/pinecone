import type { PluginManifest } from '../plugin-runtime';
import { webhookAdvancedPlugin } from './webhook-advanced.plugin';
import { eventNotifierPlugin } from './event-notifier.plugin';
import { reportTemplatesPlugin } from './report-templates.plugin';
import { kbDocxExportPlugin } from './kb-docx-export.plugin';
import { importJiraPlugin } from './import-jira.plugin';

/**
 * 第一方插件注册表（2026-12-03：5 个插件全部可执行，无一占位）。
 * 顺序 = 市场清单展示顺序。
 */
export const PLUGIN_REGISTRY: PluginManifest[] = [
  webhookAdvancedPlugin,
  eventNotifierPlugin,
  reportTemplatesPlugin,
  kbDocxExportPlugin,
  importJiraPlugin,
];

export function findPlugin(pluginId: string): PluginManifest | undefined {
  return PLUGIN_REGISTRY.find((p) => p.id === pluginId);
}

export {
  webhookAdvancedPlugin,
  eventNotifierPlugin,
  reportTemplatesPlugin,
  kbDocxExportPlugin,
  importJiraPlugin,
};
