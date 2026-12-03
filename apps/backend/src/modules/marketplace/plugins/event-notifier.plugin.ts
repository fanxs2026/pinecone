import type { PluginManifest } from '../plugin-runtime';

/**
 * 插件 2/5：事件通知器（G11 SDK 示例，2026-12-03 升级为可按事件过滤的可用插件）。
 *
 * 能力：任意事件 → POST 到配置的 URL（透传 { event, workspaceId, payload }），
 * 支持事件名过滤（`STORY.CREATED`、`*.STATUS_CHANGED`）与自定义请求头。
 * 钩子：onEvent；函数：preview（返回将被投递的请求体，不出网）。
 */

const CODE = `
function matchPattern(pattern, name) {
  if (!pattern) return true;
  var p = String(pattern).trim();
  if (!p || p === '*') return true;
  var re = new RegExp('^' + p.split('*').map(function (s) {
    return s.replace(/[.+?^\\\${}()|[\\]\\\\]/g, '\\\\\$&');
  }).join('.*') + '$');
  return re.test(name);
}

function matchesAny(list, name) {
  if (!list) return true;
  var patterns = String(list).split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  if (patterns.length === 0) return true;
  for (var i = 0; i < patterns.length; i++) {
    if (matchPattern(patterns[i], name)) return true;
  }
  return false;
}

function buildBody(ctx, pretty) {
  return JSON.stringify({
    event: ctx.eventName,
    workspaceId: ctx.workspaceId || null,
    entityType: (ctx.payload && ctx.payload.entityType) || ctx.entityType || null,
    entityId: ctx.entityId || null,
    occurredAt: ctx.occurredAt || new Date().toISOString(),
    payload: ctx.payload || null
  }, null, pretty ? 2 : 0);
}

function parseHeaders(raw) {
  if (!raw) return {};
  try {
    var obj = JSON.parse(String(raw));
    var out = {};
    if (obj && typeof obj === 'object') {
      for (var k in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) out[String(k)] = String(obj[k]);
      }
    }
    return out;
  } catch (e) {
    return {};
  }
}

module.exports = {
  onEvent: function (ctx) {
    var cfg = ctx.config || {};
    if (!cfg.url) return null;
    if (!matchesAny(cfg.events, ctx.eventName)) return null;
    var headers = parseHeaders(cfg.headers);
    headers['Content-Type'] = 'application/json';
    headers['User-Agent'] = 'Pinecone-Plugin/event-notifier';
    return {
      method: (String(cfg.method || 'POST').toUpperCase() === 'PUT' ? 'PUT' : 'POST'),
      url: cfg.url,
      headers: headers,
      body: buildBody(ctx, false)
    };
  },

  preview: function (ctx) {
    var cfg = ctx.config || {};
    return {
      matched: matchesAny(cfg.events, ctx.eventName),
      url: cfg.url || '',
      method: String(cfg.method || 'POST').toUpperCase(),
      headers: parseHeaders(cfg.headers),
      body: buildBody(ctx, true)
    };
  }
};
`;

export const eventNotifierPlugin: PluginManifest = {
  id: 'event-notifier',
  name: '事件通知器（示例插件）',
  version: '1.1.0',
  description: 'G11 SDK 示例：任意事件 POST 到配置的 URL，可按事件名通配过滤、自定义请求头',
  kind: 'WEBHOOK',
  tags: ['webhook', '通知', 'SDK 示例'],
  hooks: ['onEvent'],
  functions: ['preview'],
  capabilities: ['config', 'webhook-test'],
  configFields: [
    {
      key: 'url',
      label: '接收地址',
      type: 'url',
      required: true,
      placeholder: 'https://example.com/pinecone/events',
      help: '必须是公网可达地址，内网地址默认拒绝（SSRF 防护）',
    },
    {
      key: 'events',
      label: '事件过滤（逗号分隔，留空=全部）',
      type: 'text',
      placeholder: 'STORY.CREATED, *.STATUS_CHANGED',
      help: '支持 * 通配；事件名格式 {ENTITY}.{ACTION}，如 IDEA.CREATED / SUPPORT.STATUS_CHANGED',
    },
    {
      key: 'method',
      label: '请求方法',
      type: 'select',
      default: 'POST',
      options: [
        { value: 'POST', label: 'POST' },
        { value: 'PUT', label: 'PUT' },
      ],
    },
    {
      key: 'headers',
      label: '附加请求头（JSON，可选）',
      type: 'textarea',
      placeholder: '{"X-Auth-Token":"..."}',
    },
  ],
  code: CODE,
};
