import type { DocxBlock } from './docx';

/**
 * Markdown 子集 → DOCX 块（2026-12-03，供报表模板插件产物导出 Word）。
 * 支持：# ~ ### 标题、> 引用（渲染为灰色 meta）、- 列表、| 表格 |、普通段落。
 * 行内标记（**粗体** / `code` / [链接](url)）做降级处理：保留文字、去掉符号。
 */

function stripInline(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\{\{(\w+)\}\}/g, '{{$1}}')
    .trim();
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

const isSeparatorRow = (line: string): boolean => /^\|?[\s:-]*-{3,}[\s:|-]*\|?$/.test(line.trim()) && line.includes('-');

export function markdownToBlocks(markdown: string): DocxBlock[] {
  const lines = String(markdown ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: DocxBlock[] = [];
  let paragraph: string[] = [];
  let titleUsed = false;

  const flush = () => {
    const text = stripInline(paragraph.join(' ').replace(/\s+/g, ' '));
    if (text) blocks.push({ type: 'p', text });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trimEnd();
    const trimmed = line.trim();

    if (!trimmed) {
      flush();
      continue;
    }

    // 表格：当前行以 | 开头且下一行是分隔行
    if (trimmed.startsWith('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      flush();
      const rows: string[][] = [splitRow(trimmed).map(stripInline)];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitRow(lines[i]).map(stripInline));
        i++;
      }
      i--;
      blocks.push({ type: 'table', rows });
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      const text = stripInline(heading[2]);
      if (level === 1 && !titleUsed) {
        blocks.push({ type: 'title', text });
        titleUsed = true;
      } else if (level <= 2) {
        blocks.push({ type: level === 1 ? 'h1' : 'h2', text });
      } else {
        blocks.push({ type: 'h3', text });
      }
      continue;
    }

    if (trimmed.startsWith('>')) {
      flush();
      blocks.push({ type: 'meta', text: stripInline(trimmed.replace(/^>\s?/, '')) });
      continue;
    }

    const bullet = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      flush();
      blocks.push({ type: 'bullet', text: stripInline(bullet[1]) });
      continue;
    }

    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}
