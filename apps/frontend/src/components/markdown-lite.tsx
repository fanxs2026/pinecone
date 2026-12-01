'use client';

import React from 'react';

/**
 * 轻量 Markdown 渲染（2026-12-01）。
 *
 * 为什么不用 react-markdown：本项目网络环境装依赖超时（registry 不可达），
 * 且这里只需要渲染 LLM 输出的几种固定语法。自己实现的好处是零依赖、包体积不变，
 * 并且**完全不使用 dangerouslySetInnerHTML**——所有输出都是 React 元素，
 * 天然免疫 XSS（模型返回的 `<script>` 只会当普通文本显示）。
 *
 * 支持：标题(h1-h4) / 段落 / 无序·有序列表 / 表格 / 代码块 / 行内代码 /
 *       粗体 / 斜体 / 分隔线 / http(s) 链接。
 */

type Block =
  | { type: 'code'; lang?: string; lines: string[] }
  | { type: 'heading'; level: number; text: string }
  | { type: 'ul' | 'ol'; items: string[] }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'p'; text: string };

const LIST_UL = /^\s*[-*+]\s+/;
const LIST_OL = /^\s*\d+[.)]\s+/;

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isBlockStart(line: string): boolean {
  return (
    /^```/.test(line.trim()) ||
    /^(#{1,4})\s+/.test(line) ||
    /^(-{3,}|\*{3,}|_{3,})$/.test(line.trim()) ||
    LIST_UL.test(line) ||
    LIST_OL.test(line)
  );
}

function parseBlocks(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 代码块
    if (/^```/.test(line.trim())) {
      const lang = line.trim().slice(3).trim();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        body.push(lines[i]);
        i++;
      }
      i++; // 跳过闭合 ```
      blocks.push({ type: 'code', lang, lines: body });
      continue;
    }

    // 标题
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // 表格：当前行含 |，且下一行是 |---| 分隔行
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]*-[\s:|-]*\|?\s*$/.test(lines[i + 1]) &&
      lines[i + 1].includes('-')
    ) {
      const header = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    // 无序列表
    if (LIST_UL.test(line)) {
      const items: string[] = [];
      while (i < lines.length && LIST_UL.test(lines[i])) {
        items.push(lines[i].replace(LIST_UL, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 有序列表
    if (LIST_OL.test(line)) {
      const items: string[] = [];
      while (i < lines.length && LIST_OL.test(lines[i])) {
        items.push(lines[i].replace(LIST_OL, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 空行
    if (line.trim() === '') {
      i++;
      continue;
    }

    // 段落：吃到空行或下一个块起始
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    // 中文换行不需要空格，直接拼接更自然
    blocks.push({ type: 'p', text: para.join('') });
  }

  return blocks;
}

/** 行内语法：`code` / **bold** / *italic* / [text](http(s)://...) */
const INLINE_RE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g;

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let idx = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const start = m.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    const key = `${keyPrefix}-i${idx++}`;
    if (m[1]) {
      nodes.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
          {m[1].slice(1, -1)}
        </code>,
      );
    } else if (m[2]) {
      nodes.push(
        <strong key={key} className="font-semibold">
          {m[2].slice(2, -2)}
        </strong>,
      );
    } else if (m[3]) {
      nodes.push(
        <em key={key} className="italic">
          {m[3].slice(1, -1)}
        </em>,
      );
    } else if (m[4] && m[5]) {
      nodes.push(
        <a
          key={key}
          href={m[5]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline underline-offset-2"
        >
          {m[4]}
        </a>,
      );
    }
    last = start + m[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const HEADING_CLASS: Record<number, string> = {
  1: 'mt-3 mb-1.5 text-base font-semibold',
  2: 'mt-3 mb-1.5 text-[15px] font-semibold',
  3: 'mt-2 mb-1 text-sm font-semibold',
  4: 'mt-2 mb-1 text-sm font-medium',
};

/**
 * 解析上限（2026-12-01）。
 * 正常 LLM 输出远小于此（maxTokens 上限 900，通常 <50KB）。
 * 超过则降级为纯文本，避免异常长的内容让 parseBlocks 逐行 + 逐块正则的开销拖慢渲染。
 */
const MAX_PARSE_CHARS = 200_000;

export function MarkdownLite({ content, className = '' }: { content: string; className?: string }) {
  if (!content) return null;

  if (content.length > MAX_PARSE_CHARS) {
    return (
      <div className={`whitespace-pre-wrap text-sm leading-relaxed ${className}`}>
        {content.slice(0, MAX_PARSE_CHARS)}
        <span className="mt-1 block text-xs text-muted-foreground">
          （内容过长，仅显示前 {MAX_PARSE_CHARS.toLocaleString()} 个字符）
        </span>
      </div>
    );
  }

  const blocks = parseBlocks(content);

  return (
    <div className={`space-y-2 text-sm leading-relaxed ${className}`}>
      {blocks.map((b, bi) => {
        switch (b.type) {
          case 'heading': {
            // 用语义化标签（屏幕阅读器可识别文档层级），样式仍由 HEADING_CLASS 控制
            const Tag = `h${Math.min(4, Math.max(1, b.level))}` as 'h1' | 'h2' | 'h3' | 'h4';
            return (
              <Tag key={bi} className={HEADING_CLASS[b.level] ?? HEADING_CLASS[4]}>
                {renderInline(b.text, `h${bi}`)}
              </Tag>
            );
          }
          case 'hr':
            return <hr key={bi} className="my-2 border-border" />;
          case 'code':
            return (
              <pre
                key={bi}
                className="overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs leading-relaxed"
              >
                <code>{b.lines.join('\n')}</code>
              </pre>
            );
          case 'ul':
            return (
              <ul key={bi} className="list-disc space-y-0.5 pl-5">
                {b.items.map((it, i) => (
                  <li key={i}>{renderInline(it, `u${bi}-${i}`)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={bi} className="list-decimal space-y-0.5 pl-5">
                {b.items.map((it, i) => (
                  <li key={i}>{renderInline(it, `o${bi}-${i}`)}</li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={bi} className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>
                      {b.header.map((h, i) => (
                        <th
                          key={i}
                          className="border border-border bg-muted px-2 py-1 text-left font-medium"
                        >
                          {renderInline(h, `th${bi}-${i}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, ri) => (
                      <tr key={ri}>
                        {b.header.map((_, ci) => (
                          <td key={ci} className="border border-border px-2 py-1 align-top">
                            {renderInline(row[ci] ?? '', `td${bi}-${ri}-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return (
              <p key={bi} className="whitespace-pre-wrap">
                {renderInline(b.text, `p${bi}`)}
              </p>
            );
        }
      })}
    </div>
  );
}

export default MarkdownLite;
