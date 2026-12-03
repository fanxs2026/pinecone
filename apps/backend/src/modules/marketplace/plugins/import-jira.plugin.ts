import type { PluginManifest } from '../plugin-runtime';

/**
 * 插件 5/5：Jira 导入器（原「从 Jira CSV/XML 导入（预留）」→ 2026-12-03 落地）。
 *
 * 能力：解析 Jira 导出的 CSV/XLSX，按 Issue Type 分流为 Pinecone 实体——
 * Epic → Feature、Story/Task/Improvement → Story、Sub-task → Story（自动挂父任务）、
 * Bug → Support(DEFECT)。**字段识别与状态/优先级/严重度换算在插件沙箱内完成**，
 * CSV 解析与写库由宿主完成（插件无 I/O）。
 * 函数：describe / mapIssue。
 */

const CODE = `
var ALIASES = {
  key: ['issue key', 'key', 'key id', '编号', 'issue id'],
  type: ['issue type', 'type', '类型'],
  summary: ['summary', 'title', '标题', '摘要'],
  description: ['description', '描述', '详细描述'],
  status: ['status', '状态'],
  priority: ['priority', '优先级'],
  labels: ['labels', 'label', '标签'],
  assignee: ['assignee', 'assignee name', '负责人', '经办人'],
  parent: ['parent', 'parent key', 'parent summary', 'parent id', 'epic link', 'epic name', '父任务'],
  points: ['story points', 'story point estimate', 'custom field (story points)', '故事点', '点数']
};

var STATUS_MAP = {
  'to do': 'OPEN', 'todo': 'OPEN', 'open': 'OPEN', 'backlog': 'OPEN', 'new': 'OPEN', 'reopened': 'OPEN',
  'in progress': 'IN_PROGRESS', 'in-progress': 'IN_PROGRESS', 'doing': 'IN_PROGRESS', '进行中': 'IN_PROGRESS',
  'in review': 'REVIEW', 'in-review': 'REVIEW', 'review': 'REVIEW', 'code review': 'REVIEW', '评审中': 'REVIEW',
  'done': 'DONE', 'closed': 'DONE', 'resolved': 'DONE', 'fixed': 'DONE', '完成': 'DONE',
  'blocked': 'BLOCKED', 'on hold': 'BLOCKED', '阻塞': 'BLOCKED'
};

var PRIORITY_MAP = {
  'highest': 'P1', 'blocker': 'P1', 'critical': 'P1', 'urgent': 'P1',
  'high': 'P2', 'major': 'P2',
  'medium': 'P3', 'normal': 'P3', 'minor': 'P4',
  'low': 'P4', 'lowest': 'P5', 'trivial': 'P5'
};

var SEVERITY_MAP = {
  'highest': 'CRITICAL', 'blocker': 'CRITICAL', 'critical': 'CRITICAL',
  'high': 'MAJOR', 'major': 'MAJOR',
  'medium': 'MINOR', 'normal': 'MINOR', 'minor': 'MINOR',
  'low': 'TRIVIAL', 'lowest': 'TRIVIAL', 'trivial': 'TRIVIAL'
};

function norm(v) { return String(v === undefined || v === null ? '' : v).trim(); }
function lower(v) { return norm(v).toLowerCase(); }

function findField(row, field) {
  var aliases = ALIASES[field] || [];
  var keys = Object.keys(row || {});
  var i, k;
  for (i = 0; i < keys.length; i++) {
    var lk = lower(keys[i]);
    for (k = 0; k < aliases.length; k++) {
      if (lk === aliases[k]) return norm(row[keys[i]]);
    }
  }
  for (i = 0; i < keys.length; i++) {
    var lk2 = lower(keys[i]);
    for (k = 0; k < aliases.length; k++) {
      if (aliases[k].length > 4 && lk2.indexOf(aliases[k]) >= 0) return norm(row[keys[i]]);
    }
  }
  return '';
}

function mapStatus(v) {
  var s = lower(v);
  if (STATUS_MAP[s]) return STATUS_MAP[s];
  var keys = Object.keys(STATUS_MAP);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].length > 3 && s.indexOf(keys[i]) >= 0) return STATUS_MAP[keys[i]];
  }
  return 'OPEN';
}

function mapPriority(v, fallback) {
  var s = lower(v);
  return PRIORITY_MAP[s] || fallback || 'P3';
}

function mapSeverity(v) {
  var s = lower(v);
  return SEVERITY_MAP[s] || 'MINOR';
}

function classify(type) {
  var t = lower(type);
  if (!t) return 'STORY';
  if (t.indexOf('epic') >= 0 || t.indexOf('史诗') >= 0) return 'FEATURE';
  if (t.indexOf('bug') >= 0 || t.indexOf('defect') >= 0 || t.indexOf('缺陷') >= 0) return 'SUPPORT';
  if (t.indexOf('sub') >= 0 || t.indexOf('子任务') >= 0) return 'SUBTASK';
  return 'STORY';
}

function splitLabels(raw) {
  return norm(raw).split(/[,;|]/).map(function (s) { return s.trim(); }).filter(Boolean);
}

/** 列识别报告（配置/预览面板用）：哪些列被识别为哪个字段 */
function describe(ctx) {
  var headers = ctx.headers || [];
  var recognized = [];
  var unknown = [];
  for (var i = 0; i < headers.length; i++) {
    var row = {};
    row[headers[i]] = 'x';
    var hit = '';
    var fields = Object.keys(ALIASES);
    for (var f = 0; f < fields.length; f++) {
      if (findField(row, fields[f]) === 'x') { hit = fields[f]; break; }
    }
    if (hit) recognized.push({ column: headers[i], field: hit });
    else unknown.push(headers[i]);
  }
  return { recognized: recognized, unknown: unknown, supportedFields: Object.keys(ALIASES) };
}

/**
 * 单行映射：返回 { entity, fields, parentKey, externalKey, tag, skip }
 * entity ∈ FEATURE | STORY | SUPPORT；skip 非空表示该行跳过并给出原因。
 */
function mapIssue(ctx) {
  var row = ctx.row || {};
  var title = findField(row, 'summary');
  if (!title) return { skip: '缺少 Summary（标题）列或值为空' };

  var type = findField(row, 'type');
  var kind = classify(type);
  if (kind === 'SUBTASK') kind = 'STORY';

  var description = findField(row, 'description');
  var status = mapStatus(findField(row, 'status'));
  var priority = mapPriority(findField(row, 'priority'), ctx.defaultPriority || 'P3');
  var labels = splitLabels(findField(row, 'labels'));
  var externalKey = findField(row, 'key');
  var tag = externalKey ? 'jira:' + externalKey : '';
  var tags = labels.slice(0);
  if (tag) tags.push(tag);

  var fields = {
    title: title,
    description: description || undefined,
    status: status,
    tags: tags
  };

  if (kind === 'SUPPORT') {
    fields.type = 'DEFECT';
    fields.severity = mapSeverity(findField(row, 'priority'));
    fields.discoveryPhase = 'PRODUCTION';
    return { entity: 'SUPPORT', fields: fields, externalKey: externalKey, tag: tag };
  }

  fields.priority = priority;
  var pointsRaw = findField(row, 'points');
  if (pointsRaw) {
    var pts = parseInt(pointsRaw, 10);
    if (isFinite(pts) && pts >= 0 && pts <= 100) fields.storyPoints = pts;
  }
  var parentRaw = findField(row, 'parent');
  var parentKey = parentRaw ? (parentRaw.match(/[A-Za-z][A-Za-z0-9_]*?-\\d+/) || [parentRaw])[0] : '';
  if (kind === 'FEATURE') {
    return { entity: 'FEATURE', fields: fields, externalKey: externalKey, tag: tag };
  }
  fields.kind = 'FEATURE';
  return { entity: 'STORY', fields: fields, parentKey: parentKey || undefined, externalKey: externalKey, tag: tag };
}

// 批量映射（宿主按 200 行/批调用，避免逐行重启沙箱）
function mapIssues(ctx) {
  var rows = ctx.rows || [];
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    out.push(mapIssue({ row: rows[i], defaultPriority: ctx.defaultPriority }));
  }
  return out;
}

module.exports = {
  describe: describe,
  mapIssue: mapIssue,
  mapIssues: mapIssues,
  // 供 UI 展示换算规则（避免前端硬编码一份）
  rules: function () {
    return {
      entityMap: [
        { jira: 'Epic', pinecone: 'Feature' },
        { jira: 'Story / Task / Improvement', pinecone: 'Story' },
        { jira: 'Sub-task', pinecone: 'Story（自动挂父任务）' },
        { jira: 'Bug / Defect', pinecone: 'Support（type=DEFECT）' }
      ],
      statusMap: STATUS_MAP,
      priorityMap: PRIORITY_MAP,
      severityMap: SEVERITY_MAP
    };
  }
};
`;

export const importJiraPlugin: PluginManifest = {
  id: 'import-jira',
  name: 'Jira 导入器',
  version: '1.1.0',
  description: '解析 Jira 导出的 CSV/XLSX：Epic→功能、Story/Task→任务、Bug→缺陷，含状态/优先级换算与去重',
  kind: 'IMPORT',
  tags: ['Jira', '导入', '迁移'],
  hooks: [],
  functions: ['describe', 'mapIssue', 'mapIssues', 'rules'],
  capabilities: ['jira-import'],
  code: CODE,
};
