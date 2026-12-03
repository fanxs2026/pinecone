import type { PluginManifest } from '../plugin-runtime';

/**
 * 插件 3/5：报表模板库（原「预设报表」占位 → 2026-12-03 落地）。
 *
 * 能力：3 套预设报表（执行摘要 / 发布评审 / 客户反馈汇总）。
 * 数据由宿主从既有 ReportsService 聚合后传入，**排版与口径说明由插件在沙箱内完成**
 * （纯逻辑、无 I/O）；产物为 Markdown，宿主负责预览与 DOCX 导出。
 * 函数：getTemplates / renderReport。
 */

const CODE = `
var TEMPLATES = [
  {
    id: 'exec-digest',
    name: '执行摘要（周报/月度）',
    description: '迭代进度 + 吞吐速率 + 工时偏差，面向管理层的一页纸摘要',
    sections: ['progress', 'velocity', 'effort'],
    params: ['days']
  },
  {
    id: 'release-review',
    name: '发布评审报告',
    description: '按发布的测试通过率、缺陷严重度分布、逃逸率与 MTTR + 测试覆盖率',
    sections: ['quality', 'coverage'],
    params: []
  },
  {
    id: 'customer-feedback',
    name: '客户反馈汇总',
    description: '投票 Top 实体、主题榜、RICE/ICE 评分分布与反馈→缺陷转化率',
    sections: ['discovery'],
    params: []
  }
];

function num(v, d) {
  var n = Number(v);
  return isFinite(n) ? n : (d || 0);
}
function round(n, p) {
  var m = Math.pow(10, p === undefined ? 2 : p);
  return Math.round(num(n) * m) / m;
}
function arr(v) { return v && v.length ? v : []; }
function table(headers, rows) {
  if (!rows.length) return '_（本区间无数据）_';
  var out = ['| ' + headers.join(' | ') + ' |'];
  out.push('|' + headers.map(function () { return ' --- '; }).join('|') + '|');
  for (var i = 0; i < rows.length; i++) {
    out.push('| ' + rows[i].map(function (c) {
      var s = c === null || c === undefined ? '' : String(c);
      return s.replace(/\\|/g, '\\\\|').replace(/\\n/g, ' ');
    }).join(' | ') + ' |');
  }
  return out.join('\\n');
}

function sectionProgress(data) {
  var o = data.overview || {};
  var lines = ['## 一、进展概览', ''];
  var sprints = arr(o.sprintProgress);
  var doneSprints = sprints.filter(function (s) { return s.status === 'COMPLETED' || s.status === 'CLOSED'; });
  lines.push('- 统计窗口：近 ' + num(o.days, 30) + ' 天');
  lines.push('- 迭代总数：' + sprints.length + '（已归档 ' + doneSprints.length + '）');
  var totalStories = sprints.reduce(function (a, s) { return a + num(s.total); }, 0);
  var doneStories = sprints.reduce(function (a, s) { return a + num(s.done); }, 0);
  lines.push('- 任务完成：' + doneStories + ' / ' + totalStories +
    (totalStories ? '（' + round((doneStories / totalStories) * 100, 1) + '%）' : ''));
  lines.push('');
  lines.push('### 迭代进度');
  lines.push(table(['迭代', '状态', '任务数', '已完成', '完成率'], sprints.map(function (s) {
    return [s.name, s.status, num(s.total), num(s.done), num(s.percent) + '%'];
  })));
  var defect = arr(o.defectTrend);
  if (defect.length) {
    var created = defect.reduce(function (a, d) { return a + num(d.created); }, 0);
    var closed = defect.reduce(function (a, d) { return a + num(d.closed); }, 0);
    lines.push('');
    lines.push('### 缺陷趋势（近 ' + num(o.days, 30) + ' 天）');
    lines.push('- 新增 ' + created + ' 条 / 关闭 ' + closed + ' 条 → 净' +
      (created - closed > 0 ? '增 ' + (created - closed) : '减 ' + (closed - created)) + ' 条');
  }
  lines.push('');
  return lines.join('\\n');
}

function sectionVelocity(data) {
  var v = data.velocity || {};
  var items = arr(v.items);
  var totals = v.totals || {};
  var lines = ['## 二、吞吐速率', ''];
  lines.push('- 统计迭代：' + num(totals.sprints, items.length) + ' 个');
  lines.push('- 完成点数合计：' + round(totals.points) + '，平均每迭代 ' + round(totals.avgPerSprint) + ' 点');
  lines.push('');
  lines.push(table(['迭代', '完成点数', '完成任务数', '滚动均值'], items.map(function (it) {
    return [it.name, round(it.completedPoints), num(it.completedCount), round(it.avgPoints)];
  })));
  lines.push('');
  return lines.join('\\n');
}

function sectionEffort(data) {
  var t = data.timeReports || {};
  var items = arr(t.items).slice(0, 15);
  var totals = t.totals || {};
  var est = num(totals.estimatedHours);
  var act = num(totals.actualHours);
  var lines = ['## 三、工时偏差', ''];
  lines.push('- 预估合计：' + round(est, 1) + ' h ｜ 实际合计：' + round(act, 1) + ' h ｜ 偏差：' +
    round(act - est, 1) + ' h' + (est > 0 ? '（' + round(((act - est) / est) * 100, 1) + '%）' : ''));
  lines.push('');
  lines.push(table(['维度', '预估(h)', '实际(h)', '偏差(h)'], items.map(function (it) {
    return [it.key, round(it.estimatedHours, 1), round(it.actualHours, 1), round(it.variance, 1)];
  })));
  lines.push('');
  return lines.join('\\n');
}

function sectionQuality(data) {
  var q = data.quality || {};
  var releases = arr(q.releases);
  var lines = ['# 发布评审报告', ''];
  lines.push('> 口径：逃逸率 = 生产/客户发现缺陷 ÷（测试发现 + 生产/客户发现）；MTTR 取已关闭缺陷平均修复时长');
  lines.push('');
  lines.push('## 一、发布质量总览');
  lines.push('');
  lines.push(table(
    ['发布', '测试数', '通过率', '缺陷数', '未关闭', '严重', '逃逸率', 'MTTR(h)'],
    releases.map(function (r) {
      var ts = r.testStats || {};
      var d = r.defects || {};
      var sev = d.severity || {};
      return [
        (r.name || '') + (r.version ? ' (' + r.version + ')' : ''),
        num(ts.total), round(ts.passRate, 1) + '%',
        num(d.total), num(d.open), num(sev.CRITICAL) + '/' + num(sev.MAJOR),
        round(d.escapeRate, 1) + '%', round(d.mttrHours, 1)
      ];
    })
  ));
  lines.push('');
  var risky = releases.filter(function (r) {
    return num((r.defects || {}).escapeRate) >= 30 || num((r.defects || {}).open) > 0;
  });
  lines.push('## 二、风险提示');
  lines.push('');
  if (!risky.length) {
    lines.push('- 各发布无未关闭缺陷，逃逸率均在阈值内。');
  } else {
    for (var i = 0; i < risky.length && i < 8; i++) {
      var r = risky[i];
      var d = r.defects || {};
      lines.push('- **' + r.name + '**：未关闭 ' + num(d.open) + ' 条，逃逸率 ' + round(d.escapeRate, 1) +
        '%，严重缺陷 ' + num((d.severity || {}).CRITICAL) + ' 条');
    }
  }
  lines.push('');
  return lines.join('\\n');
}

function sectionCoverage(data) {
  var c = data.coverage || {};
  var lines = ['## 三、测试覆盖率', ''];
  lines.push('- 任务总数：' + num(c.total) + ' ｜ 已覆盖：' + num(c.covered) +
    ' ｜ 覆盖率：' + round(c.coverageRate, 1) + '%');
  lines.push('');
  lines.push('### 按发布');
  lines.push(table(['发布', '任务数', '已覆盖', '覆盖率'], arr(c.byRelease).map(function (r) {
    return [(r.name || '') + (r.version ? ' (' + r.version + ')' : ''), num(r.total), num(r.covered), round(r.rate, 1) + '%'];
  })));
  lines.push('');
  lines.push('### 按用例类型');
  lines.push(table(['类型', '用例数', '已覆盖', '覆盖率'], arr(c.byType).map(function (t) {
    return [t.type, num(t.total), num(t.covered), round(t.rate, 1) + '%'];
  })));
  var uncovered = arr(c.uncovered).slice(0, 10);
  if (uncovered.length) {
    lines.push('');
    lines.push('### 未覆盖任务（前 10）');
    for (var i = 0; i < uncovered.length; i++) {
      lines.push('- ' + (uncovered[i].code || '') + ' ' + uncovered[i].title);
    }
  }
  lines.push('');
  return lines.join('\\n');
}

function sectionDiscovery(data) {
  var d = data.discovery || {};
  var lines = ['# 客户反馈汇总', ''];
  var conv = d.conversion || {};
  lines.push('> 口径：转化率 = 缺陷类反馈 ÷ 反馈总量；投票与评分取当前实时值');
  lines.push('');
  lines.push('## 一、反馈结构');
  lines.push('');
  lines.push('- 反馈总量：' + num(conv.total) + ' ｜ 缺陷类：' + num(conv.defectCount) +
    ' ｜ 转化率：' + round(conv.defectRate, 1) + '% ｜ 未关闭缺陷：' + num(conv.openDefects));
  var sev = conv.severity || {};
  lines.push('- 严重度分布：CRITICAL ' + num(sev.CRITICAL) + ' / MAJOR ' + num(sev.MAJOR) +
    ' / MINOR ' + num(sev.MINOR) + ' / TRIVIAL ' + num(sev.TRIVIAL) + ' / 未标注 ' + num(sev.UNLABELED));
  lines.push('');
  var tops = arr(d.topEntities);
  lines.push('## 二、高票诉求 Top 榜');
  lines.push('');
  if (!tops.length) {
    lines.push('- 暂无投票数据。');
  }
  for (var i = 0; i < tops.length; i++) {
    var g = tops[i];
    lines.push('### ' + g.type);
    lines.push('');
    lines.push(table(['诉求', '票数'], arr(g.items).map(function (it) { return [it.title, num(it.votes)]; })));
    lines.push('');
  }
  var themes = arr(d.themes).slice(0, 10);
  lines.push('## 三、主题聚合');
  lines.push('');
  lines.push(table(['主题', '关联实体', '票数'], themes.map(function (t) {
    return [t.title, num(t.entityCount), num(t.votes)];
  })));
  var scores = arr(d.scoreDistribution);
  if (scores.length) {
    lines.push('');
    lines.push('## 四、评分分布');
    lines.push('');
    lines.push(table(['模型', '样本', '平均分', '最高', '最低'], scores.map(function (s) {
      return [s.model, num(s.count), round(s.avg), round(s.max), round(s.min)];
    })));
  }
  lines.push('');
  return lines.join('\\n');
}

function renderReport(ctx) {
  var templateId = ctx.templateId;
  var tpl = null;
  for (var i = 0; i < TEMPLATES.length; i++) {
    if (TEMPLATES[i].id === templateId) tpl = TEMPLATES[i];
  }
  if (!tpl) return null;
  var data = ctx.data || {};
  var parts = [];
  var generatedAt = ctx.generatedAt || new Date().toISOString();
  if (templateId === 'exec-digest') {
    parts.push('# ' + (ctx.workspaceName || '') + ' 执行摘要');
    parts.push('');
    parts.push('> 生成时间：' + String(generatedAt).slice(0, 16).replace('T', ' ') + ' ｜ 统计窗口：近 ' + num((data.overview || {}).days, 30) + ' 天');
    parts.push('');
    parts.push(sectionProgress(data));
    parts.push(sectionVelocity(data));
    parts.push(sectionEffort(data));
  } else if (templateId === 'release-review') {
    parts.push(sectionQuality(data));
    parts.push(sectionCoverage(data));
  } else if (templateId === 'customer-feedback') {
    parts.push(sectionDiscovery(data));
  }
  return {
    title: (ctx.workspaceName ? ctx.workspaceName + ' · ' : '') + tpl.name,
    templateId: tpl.id,
    templateName: tpl.name,
    markdown: parts.join('\\n').replace(/\\n{3,}/g, '\\n\\n')
  };
}

module.exports = {
  getTemplates: function () {
    return TEMPLATES.map(function (t) {
      return { id: t.id, name: t.name, description: t.description, sections: t.sections, params: t.params };
    });
  },
  renderReport: renderReport
};
`;

export const reportTemplatesPlugin: PluginManifest = {
  id: 'report-templates',
  name: '报表模板库',
  version: '1.1.0',
  description: '执行摘要 / 发布评审 / 客户反馈汇总三套预设报表，一键渲染预览并导出 Word',
  kind: 'REPORT',
  tags: ['报表', '周报', '发布评审', '导出'],
  hooks: [],
  functions: ['getTemplates', 'renderReport'],
  capabilities: ['report-templates'],
  code: CODE,
};
