'use client';

import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import { TiptapEditor } from '@/components/kb/tiptap-editor';

/** 富文本内容区样式：评论、任务描述、知识库只读片段共用同一套排版 */
const RICH_CONTENT_CLASS =
  'prose prose-sm max-w-none text-sm text-foreground [&_a]:text-blue-600 [&_a]:underline '
  + '[&_table]:border-collapse [&_table]:my-2 [&_table]:text-xs [&_table]:w-full '
  + '[&_th]:border [&_th]:border-border [&_th]:bg-[#dcf2dc] [&_th]:px-2 [&_th]:py-1 [&_th]:font-medium '
  + '[&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_td]:align-top '
  + '[&_img]:max-w-full [&_img]:rounded [&_img]:my-1 '
  + '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 '
  + "[&_li[data-type='taskItem']]:list-none [&_li[data-type='taskItem']_input]:mr-1.5 "
  + '[&_p]:my-1 [&_h1]:text-xl [&_h2]:text-lg [&_h3]:text-base';

/**
 * 判断一段内容是不是 HTML。
 *
 * 描述字段历史上是纯 textarea（存纯文本），升级富文本后旧数据没有标签。
 * 这里只认「确实出现了富文本结构标签」，避免把用户手打的 `a < b` 误判成 HTML。
 */
const HTML_TAG_RE = /<(p|div|br|span|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|img|blockquote|pre|code|strong|em|u|s|a)\b/i;

export function isHtmlContent(value: string | null | undefined): boolean {
  return !!value && HTML_TAG_RE.test(value);
}

/**
 * HTML → 单行纯文本（列表摘要、反馈门户预览用）。
 * 描述字段升级富文本后，任何「摘要式展示」都必须走这里，否则会把标签原文漏给用户。
 */
export function htmlToPlainText(value: string | null | undefined): string {
  if (!value) return '';
  if (!isHtmlContent(value)) return value;
  if (typeof document === 'undefined') {
    // SSR 兜底（没有 DOM 时退化为粗粒度去标签）
    return value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const holder = document.createElement('div');
  holder.innerHTML = value;
  return (holder.textContent || '').replace(/\s+/g, ' ').trim();
}

interface RichTextContentProps {
  content: string | null | undefined;
  className?: string;
  /** 无内容时的占位文案 */
  placeholder?: string;
}

/**
 * 富文本只读渲染（评论 / 任务描述 / 帮助文本）。
 * 纯文本历史数据按 pre-wrap 渲染，不会被挤成一行。
 */
export function RichTextContent({ content, className = '', placeholder }: RichTextContentProps) {
  const html = isHtmlContent(content);
  const clean = useMemo(() => (html ? DOMPurify.sanitize(content ?? '') : ''), [content, html]);

  if (!content) {
    if (!placeholder) return null;
    return <span className={`text-sm text-muted-foreground ${className}`}>{placeholder}</span>;
  }

  if (!html) {
    return <div className={`whitespace-pre-wrap text-sm ${className}`}>{content}</div>;
  }

  return (
    <div
      className={`${RICH_CONTENT_CLASS} ${className}`}
      dangerouslySetInnerHTML={{ __html: clean }}
    />
  );
}

interface RichTextEditorProps {
  value: string;
  onChange: (html: string, text: string) => void;
  placeholder?: string;
  className?: string;
  /**
   * value 变空时是否重挂载重置（评论提交后置空需要 true）。
   * 任务描述这类「一直挂着的草稿编辑器」要设 false，否则清空内容会重挂载丢焦点。
   */
  resetOnEmpty?: boolean;
}

/**
 * 富文本编辑器（评论 / 任务描述共用）。
 * 内容以 HTML 存储；提交后外部把 value 置空 → 用 key 重挂载重置编辑器。
 */
export function RichTextEditor({
  value,
  onChange,
  placeholder,
  className,
  resetOnEmpty = true,
}: RichTextEditorProps) {
  const [resetKey, setResetKey] = useState(0);
  useEffect(() => {
    if (resetOnEmpty && value === '') setResetKey((k) => k + 1);
  }, [value, resetOnEmpty]);

  return (
    <TiptapEditor
      key={resetKey}
      content={value || ''}
      outputFormat="html"
      placeholder={placeholder}
      className={className}
      onChange={(html, text) => onChange(html as string, text)}
    />
  );
}