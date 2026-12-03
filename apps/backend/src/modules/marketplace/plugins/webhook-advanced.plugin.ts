import type { PluginManifest } from '../plugin-runtime';

/**
 * 插件 1/5：Webhook 高级模板（原「本期预留」→ 2026-12-03 落地）。
 *
 * 能力：把事件总线的事件渲染成企微 / 钉钉 / 飞书 / Slack / 通用 JSON 消息体，
 * 支持 `{{变量}}` 模板与默认多行 Markdown 模板；钉钉加签由宿主代签（插件无 crypto）。
 * 钩子：onEvent（事件投递）；函数：preview（配置面板试渲染，不出网）。
 */

const CODE = `
var PROVIDERS = {
  wecom: {
    label: '企业微信群机器人',
    wrap: function (text) { return { msgtype: 'markdown', markdown: { content: text } }; }
  },
  dingtalk: {
    label: '钉钉群机器人',
    wrap: function (text) { return { msgtype: 'markdown', markdown: { title: 'Pinecone 通知', text: text } }; }
  },
  feishu: {
    label: '飞书群机器人',
    wrap: function (text) { return { msg_type: 'text', content: { text: text } }; }
  },
  slack: {
    label: 'Slack Incoming Webhook',
    wrap: function (text) { return { text: text, mrkdwn: true }; }
  },
  generic: {
    label: '通用 JSON',
    wrap: function (text) { return { text: text }; }
  }
};

var DEFAULT_TEMPLATE = [
  '**[{{entityType}}] {{title}}**',
  '',
  '- 事件：{{eventName}}',
  '- 编码：{{code}}',
  '- 状态：{{statusLine}}',
  '- 负责人：{{assigneeName}}',
  '- 时间：{{occurredAt}}',
  '- 工作区：{{workspaceName}}'
].join('\\n');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }

function fmtTime(iso) {
  var d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function buildVars(ctx) {
  var p = ctx.payload || {};
  var statusLine = '—';
  if (p.from || p.to) statusLine = String(p.from || '?') + ' → ' + String(p.to || '?');
  else if (p.status) statusLine = String(p.status);
  var when = ctx.occurredAt || new Date().toISOString();
  return {
    eventName: String(ctx.eventName || ''),
    action: String(ctx.action || (ctx.eventName || '').split('.').pop() || ''),
    entityType: String(p.entityType || ctx.entityType || ''),
    entityId: String(ctx.entityId || ''),
    code: String(p.code || '—'),
    title: String(p.title || ''),
    priority: String(p.priority || '—'),
    assigneeName: String(p.assigneeName || '未分配'),
    workspaceName: String(ctx.workspaceName || ''),
    workspaceId: String(ctx.workspaceId || ''),
    statusLine: statusLine,
    occurredAt: fmtTime(when),
    date: fmtTime(when).slice(0, 10),
    time: fmtTime(when).slice(11)
  };
}

function render(tpl, vars) {
  return String(tpl || '').replace(/\\{\\{\\s*([a-zA-Z0-9_]+)\\s*\\}\\}/g, function (_, key) {
    var v = vars[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

module.exports = {
  onEvent: function (ctx) {
    var cfg = ctx.config || {};
    var url = cfg.url;
    if (!url) return null;
    var provider = PROVIDERS[cfg.provider] ? cfg.provider : 'wecom';
    var vars = buildVars(ctx);
    var text = render(cfg.template || DEFAULT_TEMPLATE, vars);
    var body = PROVIDERS[provider].wrap(text);
    var spec = {
      method: 'POST',
      url: url,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Pinecone-Plugin/webhook-advanced'
      },
      body: JSON.stringify(body)
    };
    if (provider === 'dingtalk' && cfg.secret) {
      spec.sign = { scheme: 'dingtalk', secret: String(cfg.secret) };
    }
    return spec;
  },

  // 配置面板试渲染（纯函数、不出网）：返回最终消息文本与消息体，供用户确认后再发
  preview: function (ctx) {
    var cfg = ctx.config || {};
    var provider = PROVIDERS[cfg.provider] ? cfg.provider : 'wecom';
    var vars = buildVars(ctx);
    var text = render(cfg.template || DEFAULT_TEMPLATE, vars);
    return {
      provider: provider,
      providerLabel: PROVIDERS[provider].label,
      text: text,
      body: JSON.stringify(PROVIDERS[provider].wrap(text), null, 2),
      variables: ['eventName', 'action', 'entityType', 'code', 'title', 'priority', 'assigneeName', 'statusLine', 'occurredAt', 'date', 'time', 'workspaceName']
    };
  }
};
`;

export const webhookAdvancedPlugin: PluginManifest = {
  id: 'webhook-advanced',
  name: 'Webhook 高级模板',
  version: '1.1.0',
  description: '企微 / 钉钉 / 飞书 / Slack 群机器人消息模板：{{变量}} 渲染 + 钉钉加签，事件触发即推送',
  kind: 'WEBHOOK',
  tags: ['webhook', '通知', '企微', '钉钉', '飞书'],
  hooks: ['onEvent'],
  functions: ['preview'],
  capabilities: ['config', 'webhook-test'],
  configFields: [
    {
      key: 'url',
      label: '机器人 Webhook 地址',
      type: 'url',
      required: true,
      placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...',
      help: '必须是公网可达地址，内网地址默认拒绝（SSRF 防护）',
    },
    {
      key: 'provider',
      label: '接收端类型',
      type: 'select',
      required: true,
      default: 'wecom',
      options: [
        { value: 'wecom', label: '企业微信群机器人' },
        { value: 'dingtalk', label: '钉钉群机器人' },
        { value: 'feishu', label: '飞书群机器人' },
        { value: 'slack', label: 'Slack Incoming Webhook' },
        { value: 'generic', label: '通用 JSON' },
      ],
    },
    {
      key: 'template',
      label: '消息模板（留空用默认）',
      type: 'textarea',
      placeholder: '**[{{entityType}}] {{title}}**\n- 状态：{{statusLine}}',
      help: '可用变量：{{eventName}} {{action}} {{entityType}} {{code}} {{title}} {{priority}} {{assigneeName}} {{statusLine}} {{occurredAt}} {{date}} {{time}} {{workspaceName}}',
    },
    {
      key: 'secret',
      label: '加签密钥（钉钉可选）',
      type: 'password',
      help: '钉钉机器人「加签」密钥，填写后由服务端按 HMAC-SHA256 计算 sign 参数',
    },
  ],
  code: CODE,
};
