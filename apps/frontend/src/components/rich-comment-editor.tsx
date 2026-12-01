'use client';

import { RichTextEditor } from '@/components/rich-text-editor';

interface RichCommentEditorProps {
  value: string;
  onChange: (html: string, text: string) => void;
  placeholder?: string;
}

/**
 * 评论富文本编辑器——复用知识库完整编辑器
 * （图片/表格/任务列表/对齐/缩进/颜色/底色/字号/链接/撤销重做）
 * content/onChange 走 HTML 格式。
 *
 * 2026-11-30：编辑器主体提取到 RichTextEditor（任务描述也用它），此处仅保留评论语义。
 */
export function RichCommentEditor({ value, onChange, placeholder }: RichCommentEditorProps) {
  return <RichTextEditor value={value} onChange={onChange} placeholder={placeholder} />;
}
