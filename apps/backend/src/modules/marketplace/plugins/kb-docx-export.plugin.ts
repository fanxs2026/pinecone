import type { PluginManifest } from '../plugin-runtime';

/**
 * 插件 4/5：知识库 DOCX 导出（原「页面树批量导出（预留）」→ 2026-12-03 落地）。
 *
 * 能力：把一个知识库空间的页面树按层级组装成一册 Word 文档——
 * 目录页 + 分级标题 + 正文段落 + 条目化列表。**结构编排在插件沙箱内完成**（纯逻辑），
 * 真正的 OOXML 打包与文件落盘由宿主完成（插件无 I/O）。
 * 函数：buildManuscript。
 */

const CODE = `
function str(v) { return v === undefined || v === null ? '' : String(v); }
function fmtDate(iso) { return iso ? String(iso).slice(0, 10) : ''; }

// 正文纯文本 → 段落/列表块（保留空行分段，识别 - / * / • / 1. 开头的条目）
function bodyBlocks(text) {
  var blocks = [];
  var raw = str(text).replace(/\\r\\n/g, '\\n').replace(/\\u00a0/g, ' ');
  var lines = raw.split('\\n');
  var para = [];
  function flush() {
    if (para.length) {
      var joined = para.join(' ').replace(/\\s+/g, ' ').trim();
      if (joined) blocks.push({ type: 'p', text: joined });
      para = [];
    }
  }
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var trimmed = line.trim();
    if (!trimmed) { flush(); continue; }
    var bullet = trimmed.match(/^(?:[-*•]|\\d+[.)])\\s+(.*)\$/);
    if (bullet) {
      flush();
      blocks.push({ type: 'bullet', text: bullet[1].trim() });
      continue;
    }
    if (/^#{1,4}\\s+/.test(trimmed)) {
      flush();
      blocks.push({ type: 'h3', text: trimmed.replace(/^#{1,4}\\s+/, '') });
      continue;
    }
    para.push(trimmed);
  }
  flush();
  return blocks;
}

function buildManuscript(ctx) {
  var space = ctx.space || {};
  var pages = ctx.pages || [];
  var options = ctx.options || {};
  var includeArchived = options.includeArchived === true;
  var includeContent = options.includeContent !== false;
  var blocks = [];

  var included = [];
  for (var i = 0; i < pages.length; i++) {
    var p = pages[i];
    if (!includeArchived && p.status === 'archived') continue;
    included.push(p);
  }

  blocks.push({ type: 'title', text: str(space.name) || '知识库' });
  if (space.description) blocks.push({ type: 'p', text: str(space.description) });
  blocks.push({
    type: 'meta',
    text: '导出时间：' + fmtDate(ctx.generatedAt) + ' ｜ 页面数：' + included.length +
      (includeContent ? '' : ' ｜ 仅目录（不含正文）')
  });

  // 目录
  if (included.length) {
    blocks.push({ type: 'h1', text: '目录' });
    for (var j = 0; j < included.length; j++) {
      var d = Number(included[j].depth) || 0;
      var indent = d > 0 ? new Array(Math.min(d, 3) + 1).join('    ') : '';
      blocks.push({ type: 'tocItem', text: indent + (included[j].title || '(未命名)'), depth: d });
    }
  }

  // 正文：一级页面开新页
  for (var k = 0; k < included.length; k++) {
    var page = included[k];
    var depth = Number(page.depth) || 0;
    if (depth === 0 && k > 0) blocks.push({ type: 'pagebreak' });
    var level = depth === 0 ? 'h1' : depth === 1 ? 'h2' : 'h3';
    blocks.push({ type: level, text: str(page.title) || '(未命名)' });
    var metaBits = [];
    if (page.status) metaBits.push(page.status === 'published' ? '已发布' : page.status === 'archived' ? '已归档' : '草稿');
    if (page.authorName) metaBits.push('作者 ' + str(page.authorName));
    if (page.updatedAt) metaBits.push('更新于 ' + fmtDate(page.updatedAt));
    if (metaBits.length) blocks.push({ type: 'meta', text: metaBits.join(' ｜ ') });
    if (includeContent) {
      var body = bodyBlocks(page.contentText);
      if (body.length) {
        for (var b = 0; b < body.length; b++) blocks.push(body[b]);
      } else {
        blocks.push({ type: 'meta', text: '（该页面暂无正文）' });
      }
    }
  }

  return {
    title: str(space.name) + ' 知识库导出',
    pageCount: included.length,
    blocks: blocks
  };
}

module.exports = {
  buildManuscript: buildManuscript
};
`;

export const kbDocxExportPlugin: PluginManifest = {
  id: 'kb-docx-export',
  name: '知识库 DOCX 导出',
  version: '1.1.0',
  description: '把一个知识库空间的页面树按层级导出为一册 Word：目录 + 分级标题 + 正文 + 条目列表',
  kind: 'KB',
  tags: ['知识库', 'Word', '导出'],
  hooks: [],
  functions: ['buildManuscript'],
  capabilities: ['kb-docx-export'],
  code: CODE,
};
