'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import { TableRow } from '@tiptap/extension-table';
import { TaskList } from '@tiptap/extension-task-list';
import { TaskItem } from '@tiptap/extension-task-item';
import { TextAlign } from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Highlight } from '@tiptap/extension-highlight';
import { Link } from '@tiptap/extension-link';
import { Image } from '@tiptap/extension-image';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { kbCollabUrl, kbCollabPort } from '@/lib/runtime-config';
import { showToast } from '@/components/simple-toast';
import {
  EditorTable,
  EditorTableCell,
  EditorTableHeader,
  normalizeTableWidths,
  selectTableColumn,
  selectTableRow,
  setTableWidth,
} from './extensions/table-extensions';
import {
  Bold, Italic, Underline as UnderlineIcon, Strikethrough,
  Palette, Highlighter,
  List, ListOrdered, ListChecks,
  AlignLeft, AlignCenter, AlignRight,
  Outdent, Indent,
  Undo2, Redo2,
  Link2, Link2Off, ImageIcon, Table as TableIcon,
  PaintBucket,
  Columns3, Rows3, MoveHorizontal,
} from 'lucide-react';
import {
  AddRowAboveIcon, AddRowBelowIcon, DeleteRowIcon,
  AddColumnLeftIcon, AddColumnRightIcon, DeleteColumnIcon,
  DeleteTableIcon,
  ToggleHeaderRowIcon, ToggleHeaderColumnIcon,
  MergeCellsIcon, SplitCellIcon,
  CellAlignTopIcon, CellAlignMiddleIcon, CellAlignBottomIcon,
} from './editor-icons';

interface TiptapEditorProps {
  content?: any;
  onChange?: (json: any, text: string) => void;
  placeholder?: string;
  editable?: boolean;
  className?: string;
  /** 输出格式：'json'（KB 默认）| 'html'（评论富文本） */
  outputFormat?: 'json' | 'html';
  /** G1 P2-C 实时协同：传入则启用 Yjs（wss://HOST:3002/kb-collab?docName=<pageId>；鉴权只走 httpOnly cookie） */
  collab?: { pageId: string };
}

const FONT_COLORS = ['#000000','#434343','#666666','#999999','#b7b7b7','#cccccc',
  '#00ff00','#00ffff','#4a86e8','#0000ff','#9900ff','#ff00ff'];
const BG_COLORS = ['transparent','#fff475','#fbbc04','#f28b82','#ffab40',
  '#a8dab5','#c2e7ff','#d3e3fd','#d7aefb','#f8cee0',
  '#e6e6e6','#cccccc'];

/**
 * 自定义命令：toggle 光标所在行/列为表格标题行/列。
 * 不依赖 Tiptap 内置 toggleHeaderRow/Column（实测只处理第一行/列），
 * 通过遍历祖先找光标所在的 row 节点，再手动把 cells 替换为 TableHeader/TableCell。
 */
function toggleHeaderAtCursor(
  editor: Editor,
  type: 'row' | 'column',
): void {
  if (!editor.isActive('table')) return;

  const { state, view } = editor;
  const { schema } = state;
  const $from = state.selection.$from;

  if (type === 'row') {
    // 找光标所在 row 节点
    let rowDepth = -1;
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === 'tableRow') {
        rowDepth = d;
        break;
      }
    }
    if (rowDepth === -1) return;

    const rowPos = $from.before(rowDepth);
    const rowNode = $from.node(rowDepth);
    const firstCellType = rowNode.firstChild?.type.name;
    const isCurrentlyHeader = firstCellType === 'tableHeader';
    const targetType = isCurrentlyHeader ? schema.nodes.tableCell : schema.nodes.tableHeader;

    // 把 row 内所有 cells 替换为目标类型
    const newCells: ReturnType<typeof schema.nodes.tableCell.create>[] = [];
    rowNode.forEach((cell) => {
      if (cell.type.name === 'tableCell' || cell.type.name === 'tableHeader') {
        newCells.push(targetType.create(cell.attrs, cell.content, cell.marks));
      }
    });

    const newRow = schema.nodes.tableRow.create(rowNode.attrs, newCells);
    const tr = state.tr.replaceWith(rowPos, rowPos + rowNode.nodeSize, newRow);
    view.dispatch(tr);
  } else {
    // column：找光标所在 cell，从 cell 找 column 索引，遍历所有 row 把该 column 的 cell 替换
    let cellDepth = -1;
    for (let d = $from.depth; d > 0; d--) {
      const name = $from.node(d).type.name;
      if (name === 'tableCell' || name === 'tableHeader') {
        cellDepth = d;
        break;
      }
    }
    if (cellDepth === -1) return;

    const cellNode = $from.node(cellDepth);
    const rowDepth = cellDepth - 1; // tableRow 在 cell 的上一层（depth 值更小）
    if ($from.node(rowDepth).type.name !== 'tableRow') return;

    // 算 cell 在 row 内的 column 索引
    const rowNode = $from.node(rowDepth);
    let colIndex = $from.index(cellDepth);
    if (colIndex < 0) return;

    // 判断该 column 是否已经是 header
    const cellIsHeader = cellNode.type.name === 'tableHeader';

    // 遍历整张表，把所有 row 中该 column 索引的 cell 替换
    // depth 层级：table(d) → row(d+1) → cell(d+2)；光标在 cell 内时 cellDepth = d+2，
    // rowDepth = cellDepth-1 = d+1，所以 table 在 rowDepth-1（不是 rowDepth+1）
    const tableDepth = rowDepth - 1;
    const tableNode = $from.node(tableDepth);
    if (tableNode.type.name !== 'table') return;
    const tablePos = $from.before(tableDepth);

    // 用 mapping 记录原始位置 → 新位置
    let tr = state.tr;
    // 从下往上处理避免位置偏移
    const rowsToProcess: { rowPos: number; rowNode: { attrs: object; forEach: (cb: (child: { type: { name: string }; attrs: object; content: unknown; marks: unknown }) => void) => void; nodeSize: number } }[] = [];
    tableNode.forEach((row) => {
      if (row.type.name !== 'tableRow') return;
      // 算该 row 在 table 内的位置
      let rowOffset = 0;
      tableNode.forEach((child, childOffset) => {
        if (child === row) rowOffset = childOffset;
      });
      rowsToProcess.push({ rowPos: tablePos + 1 + rowOffset, rowNode: row });
    });

    // 倒序处理
    for (let i = rowsToProcess.length - 1; i >= 0; i--) {
      const { rowPos, rowNode: r } = rowsToProcess[i];
      const targetCells: unknown[] = [];
      let idx = 0;
      r.forEach((cell) => {
        if (cell.type.name === 'tableCell' || cell.type.name === 'tableHeader') {
          if (idx === colIndex) {
            const newType = cellIsHeader ? schema.nodes.tableCell : schema.nodes.tableHeader;
            targetCells.push(
              newType.create(
                cell.attrs as never,
                cell.content as never,
                cell.marks as never,
              ),
            );
          } else {
            targetCells.push(cell as unknown);
          }
          idx++;
        }
      });
      const newRow = schema.nodes.tableRow.create(r.attrs, targetCells as never);
      tr = tr.replaceWith(rowPos, rowPos + r.nodeSize, newRow);
    }
    view.dispatch(tr);
  }
}
const FONT_SIZES = ['12px', '14px', '16px', '18px', '20px', '24px', '30px', '36px'];

// SECURITY/STORAGE: inline images are embedded as base64 data URLs inside the
// Tiptap JSON stored in the DB — they bloat rows quickly. Cap the size; larger
// images must go through the attachment upload (uploads module) instead.
const MAX_INLINE_IMAGE_BYTES = 1024 * 1024; // 1MB

/**
 * 内嵌图片压缩（2026-11-30）。
 *
 * 评论/描述以 HTML 存库，图片只能是 base64 —— 一张 1920×1080 截图原图
 * 1~3MB，base64 再涨 33%，既撑爆请求体（后端 content 校验）也把行撑到几十 MB。
 * 策略：最长边压到 1600、JPEG 0.82；小图（≤320KB 且尺寸不超）原样保留，
 * 避免对已经足够小的图做二次有损压缩。
 */
const MAX_SOURCE_IMAGE_BYTES = 3 * 1024 * 1024; // 压缩前允许的原图上限
const COMPRESS_MAX_EDGE = 1600;
const COMPRESS_QUALITY = 0.82;
const COMPRESS_THRESHOLD_BYTES = 320 * 1024;

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode failed'));
    img.src = src;
  });
}

async function prepareInlineImage(file: File): Promise<{ dataUrl: string; width: number; height: number }> {
  const rawUrl = await readFileAsDataUrl(file);
  const probe = await loadImageElement(rawUrl);
  const naturalWidth = probe.naturalWidth || 0;
  const naturalHeight = probe.naturalHeight || 0;
  if (!naturalWidth || !naturalHeight) return { dataUrl: rawUrl, width: 0, height: 0 };

  const longest = Math.max(naturalWidth, naturalHeight);
  if (longest <= COMPRESS_MAX_EDGE && file.size <= COMPRESS_THRESHOLD_BYTES) {
    return { dataUrl: rawUrl, width: naturalWidth, height: naturalHeight };
  }

  const scale = Math.min(1, COMPRESS_MAX_EDGE / longest);
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: rawUrl, width: naturalWidth, height: naturalHeight };
  // PNG 截图转 JPEG 会丢透明底，先铺白再绘，避免出现黑底
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(probe, 0, 0, width, height);
  const compressed = canvas.toDataURL('image/jpeg', COMPRESS_QUALITY);
  // 压缩反而更大（本来就是小尺寸高质量图）时取小的那个
  return compressed.length < rawUrl.length
    ? { dataUrl: compressed, width, height }
    : { dataUrl: rawUrl, width: naturalWidth, height: naturalHeight };
}

/** 编辑区可用内容宽（扣掉 ProseMirror 左右 padding），图片/表格宽度以此为基准 */
function editorContentWidth(editor: Editor): number {
  const dom = editor.view.dom as HTMLElement;
  const style = window.getComputedStyle(dom);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(240, dom.clientWidth - padding);
}

/**
 * 插入内嵌图片：按编辑区宽度等比收缩，并把尺寸写进 width/height 属性。
 * 好处：① 贴大图不会一插入就溢出；② 图片节点一开始就有确定尺寸，
 * ResizableNodeView 的等比拖拽基准不会因为图片未解码而算成 0。
 */
function insertInlineImage(
  editor: Editor,
  image: { dataUrl: string; width: number; height: number },
): void {
  const maxWidth = editorContentWidth(editor);
  const sourceWidth = image.width || maxWidth;
  const sourceHeight = image.height || Math.round(sourceWidth * 0.62);
  const width = Math.min(sourceWidth, maxWidth);
  const height = Math.max(1, Math.round((sourceHeight / sourceWidth) * width));
  editor.chain().focus().setImage({ src: image.dataUrl, width, height }).run();
}

/**
 * 调整当前选中图片的显示宽度。
 * ratio 取 0.4 / 0.7 / 1，基准 = min(原图宽, 编辑区宽度) ——
 * 这样小图不会被放大糊掉，大图不会撑破版面；ratio=null 表示恢复原始尺寸。
 */
function resizeSelectedImage(editor: Editor, ratio: number | null): void {
  const selection = editor.state.selection as any;
  if (!selection?.node || selection.node.type.name !== 'image') return;
  if (ratio === null) {
    editor.chain().focus().updateAttributes('image', { width: null, height: null }).run();
    return;
  }
  const dom = editor.view.nodeDOM(selection.from) as HTMLElement | null;
  const img = (dom?.tagName === 'IMG' ? dom : dom?.querySelector('img')) as HTMLImageElement | null;
  const natural = img?.naturalWidth || img?.offsetWidth || editorContentWidth(editor);
  const maxBase = Math.min(natural, editorContentWidth(editor));
  const width = Math.max(60, Math.round(maxBase * ratio));
  const height = img?.naturalWidth
    ? Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * width))
    : null;
  editor.chain().focus().updateAttributes('image', { width, height }).run();
}

/** 插入表格后固化列宽并按满宽渲染（外观与之前一致，但从此列宽各自独立） */
function insertTableAndFixWidths(editor: Editor): void {
  editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  requestAnimationFrame(() => {
    normalizeTableWidths(editor);
    setTableWidth(editor, { ratio: 1 });
  });
}

export function TiptapEditor({
  content,
  onChange,
  placeholder,
  editable = true,
  className = '',
  outputFormat = 'json',
  collab,
}: TiptapEditorProps) {
  const t = useTranslations('kb');
  const c = useTranslations('common');
  const ph = placeholder ?? t('editorPlaceholder');
  const [showTextColor, setShowTextColor] = useState(false);
  // G1 P2-C：协同态维护 Yjs 文档与 provider（惰性创建，unmount 清理）
  const collabRef = useRef<{ ydoc: Y.Doc; provider: WebsocketProvider } | null>(null);
  if (collab && !collabRef.current) {
    const ydoc = new Y.Doc();
    // B4 修复（2026-08-19 上线前全检）：kb-collab WS 地址可配置（NEXT_PUBLIC_KB_COLLAB_URL，
    // 生产经 Docker build arg 注入，如 wss://host:3002/kb-collab）；未配置时回退同源 3002
    const configured = kbCollabUrl();
    // 相对路径（如 /kb-collab）表示「走当前页面的同源」，由 Caddy 反代到后端：
    // WebSocket 构造函数不接受相对 URL，必须先拼成 wss://<页面 host>/kb-collab。
    // 未配置时保留旧行为：同源 + 独立 KB_COLLAB_PORT（便携版升级前的部署形态）。
    const hasWindow = typeof window !== 'undefined';
    const wsProto = hasWindow && window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl =
      configured && configured.startsWith('/') && hasWindow
        ? `${wsProto}://${window.location.host}${configured}`
        : configured ||
          `${wsProto}://${hasWindow ? window.location.hostname : 'localhost'}:${kbCollabPort()}/kb-collab`;
    const provider = new WebsocketProvider(
      wsUrl,
      collab.pageId,
      ydoc,
      // 鉴权只走 httpOnly cookie（同站 ws 握手自动携带）。
      // P2-7（2026-12-03）：不再支持 ?token= 传 JWT —— 会进访问日志/反代日志。
    );
    collabRef.current = { ydoc, provider };
  }
  useEffect(() => {
    const cp = collabRef.current;
    return () => {
      if (cp) {
        cp.provider.destroy();
        cp.ydoc.destroy();
        collabRef.current = null;
      }
    };
  }, []);
  const [showBgColor, setShowBgColor] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [showFontSize, setShowFontSize] = useState(false);
  const [showCellBg, setShowCellBg] = useState(false);
  const [showTableWidth, setShowTableWidth] = useState(false);
  const [tableWidthInput, setTableWidthInput] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [, forceUpdate] = useState(0);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
      }),
      Placeholder.configure({ placeholder: ph }),
      Underline,
      TaskList,
      TaskItem.configure({ nested: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle.extend({
        addAttributes() {
          return {
            fontSize: {
              default: null,
              parseHTML: (el: HTMLElement) => el.style.fontSize,
              renderHTML: (attrs: Record<string, unknown>) => {
                if (!attrs.fontSize) return {};
                return { style: `font-size: ${attrs.fontSize}` };
              },
            },
            paddingLeft: {
              default: null,
              parseHTML: (el: HTMLElement) => el.style.paddingLeft,
              renderHTML: (attrs: Record<string, unknown>) => {
                if (!attrs.paddingLeft) return {};
                return { style: `padding-left: ${attrs.paddingLeft}` };
              },
            },
          };
        },
      }),
      Color,
      Highlight.configure({ multicolor: true }),
      Link.configure({ openOnClick: true }),
      // 图片可自由缩放：四角手柄拖动（等比），尺寸写进 width/height 属性，
      // 评论只读 / KB 只读 / 导出都能保真。
      Image.configure({
        inline: false,
        allowBase64: true,
        resize: {
          enabled: true,
          directions: ['bottom-left', 'bottom-right', 'top-left', 'top-right'],
          minWidth: 60,
          minHeight: 40,
          alwaysPreserveAspectRatio: true,
        },
      }),
      EditorTable,
      TableRow,
      EditorTableCell,
      EditorTableHeader,
    ],
    // G1 P2-C：协同态 Collaboration 必须是第一个扩展（接管文档状态）
    ...(collabRef.current
      ? [Collaboration.configure({ document: collabRef.current.ydoc })]
      : []),
    content: content || {
      type: 'doc',
      content: [{ type: 'paragraph' }],
    },
    editable,
    onCreate({ editor }) {
      const cp = collabRef.current;
      if (!cp) return;
      // 服务器无历史状态（首个协作者）：Yjs 文档空 → 用传入 content 初始化并上传为权威
      const seedContent = content && typeof content === 'object' && content.type === 'doc' ? content : null;
      cp.provider.on('sync', (synced: boolean) => {
        if (!synced) return;
        const docText = cp.ydoc.getText('default').toString();
        const empty = !docText.trim() && (editor.isEmpty || !editor.getJSON().content?.length);
        if (empty && seedContent) {
          editor.commands.setContent(seedContent);
        }
      });
    },
    editorProps: {
      handlePaste: (view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            event.preventDefault();
            const file = item.getAsFile();
            if (!file) return true;
            if (file.size > MAX_SOURCE_IMAGE_BYTES) {
              showToast(t('imageTooLarge'));
              return true;
            }
            prepareInlineImage(file)
              .then((image) => {
                if (editor) insertInlineImage(editor, image);
              })
              .catch(() => showToast(t('imageFailed')));
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (onChange) {
        onChange(outputFormat === 'html' ? ed.getHTML() : ed.getJSON(), ed.getText());
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    const onSelection = () => forceUpdate((n) => n + 1);
    editor.on('selectionUpdate', onSelection);
    return () => { editor.off('selectionUpdate', onSelection); };
  }, [editor]);

  // 拖拽列宽前先把所有列宽固化：未固化的列会被浏览器 auto layout 重新分配，
  // 表现为「拖一列，其他列也跟着变」。capture 阶段先于 prosemirror 的拖拽处理执行。
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom as HTMLElement;
    const onMouseDownCapture = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.classList?.contains('column-resize-handle')) return;
      normalizeTableWidths(editor);
    };
    dom.addEventListener('mousedown', onMouseDownCapture, true);
    return () => dom.removeEventListener('mousedown', onMouseDownCapture, true);
  }, [editor]);

  // 表格宽度面板与其他工具栏下拉互斥，避免两个浮层叠在一起
  useEffect(() => {
    if (showFontSize || showTextColor || showBgColor || showLink || showCellBg) {
      setShowTableWidth(false);
    }
  }, [showFontSize, showTextColor, showBgColor, showLink, showCellBg]);

  const setColor = useCallback((color: string) => {
    if (!editor) return;
    editor.chain().focus().setColor(color).run();
    setShowTextColor(false);
  }, [editor]);

  const setBgColor = useCallback((color: string) => {
    if (!editor) return;
    if (color === 'transparent') {
      editor.chain().focus().unsetHighlight().run();
    } else {
      editor.chain().focus().setHighlight({ color }).run();
    }
    setShowBgColor(false);
  }, [editor]);

  const setFontSize = useCallback((size: string) => {
    if (!editor) return;
    editor.chain().focus().setMark('textStyle', { fontSize: size }).run();
    setShowFontSize(false);
  }, [editor]);

  const setCellBg = useCallback((color: string) => {
    if (!editor) return;
    if (color === 'transparent') {
      editor.chain().focus().setCellAttribute('backgroundColor', null).run();
    } else {
      editor.chain().focus().setCellAttribute('backgroundColor', color).run();
    }
    setShowCellBg(false);
  }, [editor]);

  const indent = useCallback(() => {
    if (!editor) return;
    if (editor.isActive('listItem') || editor.isActive('taskItem')) {
      editor.chain().focus().sinkListItem('listItem').run();
    } else {
      // For paragraphs: use tab-like behavior via textStyle indent (basic CSS)
      editor.chain().focus().setMark('textStyle', { paddingLeft: '24px' }).run();
    }
  }, [editor]);

  const outdent = useCallback(() => {
    if (!editor) return;
    if (editor.isActive('listItem') || editor.isActive('taskItem')) {
      editor.chain().focus().liftListItem('listItem').run();
    } else {
      editor.chain().focus().setMark('textStyle', { paddingLeft: '0px' }).run();
    }
  }, [editor]);

  if (!editor) return null;

  const inTable = editor.isActive('table');
  const isImage = editor.isActive('image');

  const btnClass = (active = false) =>
    `rounded p-1.5 transition-colors ${
      active
        ? 'bg-primary/10 text-primary'
        : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
    }`;

  return (
    <div className={`flex min-h-0 flex-col ${className}`}>
      {editable && (
        <div className="shrink-0 bg-background">
          {/* Toolbar Row 1 (matches Confluence style) */}
          <div className="flex flex-wrap items-center gap-0.5 border-b bg-muted/30 px-3 py-1.5">
            {/* Font size dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => { setShowFontSize(!showFontSize); setShowTextColor(false); setShowBgColor(false); setShowLink(false); setShowCellBg(false); }}
                className={btnClass()}
                title={t('fontSize')}
              >
                <span className="flex items-center gap-1 text-xs font-medium">
                  <span className="hidden sm:inline">{t('fontSize')}</span>
                  <span className="text-muted-foreground">▾</span>
                </span>
              </button>
              {showFontSize && (
                <div className="absolute left-0 top-full z-50 mt-1 flex flex-col rounded border border-border bg-white shadow-lg dark:bg-slate-900">
                  {FONT_SIZES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setFontSize(s)}
                      className="px-3 py-1.5 text-left text-sm text-foreground hover:bg-accent"
                    >
                      {s}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => { editor.chain().focus().unsetMark('textStyle').run(); setShowFontSize(false); }}
                    className="border-t border-border px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent"
                  >
                    {t('clearColor')}
                  </button>
                </div>
              )}
            </div>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Format: Bold / Italic / Underline / Strikethrough */}
            <button type="button" onClick={() => editor.chain().focus().toggleBold().run()} className={btnClass(editor.isActive('bold'))} title={t('bold')}><Bold size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} className={btnClass(editor.isActive('italic'))} title={t('italic')}><Italic size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} className={btnClass(editor.isActive('underline'))} title={t('underline')}><UnderlineIcon size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} className={btnClass(editor.isActive('strike'))} title={t('strike')}><Strikethrough size={16} /></button>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Font color / Background highlight */}
            <button type="button" onClick={() => { setShowTextColor(!showTextColor); setShowBgColor(false); setShowLink(false); setShowFontSize(false); setShowCellBg(false); }} className={btnClass()} title={t('foregroundColor')}><Palette size={16} /></button>
            <button type="button" onClick={() => { setShowBgColor(!showBgColor); setShowTextColor(false); setShowLink(false); setShowFontSize(false); setShowCellBg(false); }} className={btnClass()} title={t('backgroundColor')}><Highlighter size={16} /></button>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Lists: bullet / ordered / task */}
            <button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} className={btnClass(editor.isActive('bulletList'))} title={t('bulletList')}><List size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} className={btnClass(editor.isActive('orderedList'))} title={t('orderedList')}><ListOrdered size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().toggleTaskList().run()} className={btnClass(editor.isActive('taskList'))} title={t('taskList')}><ListChecks size={16} /></button>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Outdent / Indent */}
            <button type="button" onClick={outdent} className={btnClass()} title={t('outdent')}><Outdent size={16} /></button>
            <button type="button" onClick={indent} className={btnClass()} title={t('indent')}><Indent size={16} /></button>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Text alignment: left / center / right */}
            <button type="button" onClick={() => editor.chain().focus().setTextAlign('left').run()} className={btnClass(editor.isActive({ textAlign: 'left' }))} title={t('alignLeft')}><AlignLeft size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign('center').run()} className={btnClass(editor.isActive({ textAlign: 'center' }))} title={t('alignCenter')}><AlignCenter size={16} /></button>
            <button type="button" onClick={() => editor.chain().focus().setTextAlign('right').run()} className={btnClass(editor.isActive({ textAlign: 'right' }))} title={t('alignRight')}><AlignRight size={16} /></button>

            <div className="mx-1 h-5 w-px bg-border" />

            {/* Image / Link / Table */}
            <label className={`cursor-pointer rounded p-1.5 transition-colors hover:bg-accent hover:text-accent-foreground text-muted-foreground`} title={t('insertImage')}>
              <ImageIcon size={16} />
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
                    showToast(t('imageTooLarge'));
                    e.target.value = '';
                    return;
                  }
                  prepareInlineImage(file)
                    .then((image) => insertInlineImage(editor, image))
                    .catch(() => showToast(t('imageFailed')));
                  e.target.value = '';
                }}
              />
            </label>
            <button type="button" onClick={() => {
              setShowLink(!showLink);
              setShowTextColor(false);
              setShowBgColor(false);
              setShowFontSize(false);
              setShowCellBg(false);
              if (!showLink) {
                const existing = editor.getAttributes('link').href;
                setLinkUrl(existing || 'https://');
              }
            }} className={btnClass(editor.isActive('link'))} title={t('link')}>
              {editor.isActive('link') ? <Link2 className="text-primary" size={16} /> : <Link2 size={16} />}
            </button>
            {editor.isActive('link') && (
              <button type="button" onClick={() => editor.chain().focus().unsetLink().run()} className={btnClass()} title={t('unlink')}>
                <Link2Off size={14} className="text-destructive" />
              </button>
            )}
            <button type="button" onClick={() => insertTableAndFixWidths(editor)} className={btnClass(inTable)} title={t('insertTable')}><TableIcon size={16} /></button>

            <div className="ml-auto flex items-center gap-0.5">
              <button type="button" onClick={() => editor.chain().focus().undo().run()} className={btnClass()} title={t('undo')}><Undo2 size={16} /></button>
              <button type="button" onClick={() => editor.chain().focus().redo().run()} className={btnClass()} title={t('redo')}><Redo2 size={16} /></button>
            </div>
          </div>

          {/* Toolbar Row 2 —— 图片尺寸（选中图片时出现，也可直接拖四角手柄自由缩放） */}
          {isImage && (
            <div className="flex flex-wrap items-center gap-1 border-b bg-muted/20 px-3 py-1.5">
              <span className="mr-1 flex items-center gap-1 text-xs text-muted-foreground">
                <ImageIcon size={13} /> {t('imageSize')}
              </span>
              <button
                type="button"
                onClick={() => resizeSelectedImage(editor, 0.4)}
                className="rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-accent"
              >
                {t('imageSizeSmall')}
              </button>
              <button
                type="button"
                onClick={() => resizeSelectedImage(editor, 0.7)}
                className="rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-accent"
              >
                {t('imageSizeMedium')}
              </button>
              <button
                type="button"
                onClick={() => resizeSelectedImage(editor, 1)}
                className="rounded border border-border px-2 py-0.5 text-xs text-foreground hover:bg-accent"
              >
                {t('imageSizeLarge')}
              </button>
              <button
                type="button"
                onClick={() => resizeSelectedImage(editor, null)}
                className="rounded border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent"
              >
                {t('imageSizeOriginal')}
              </button>
              <span className="ml-1 text-[11px] text-muted-foreground">{t('imageResizeHint')}</span>
            </div>
          )}

          {/* Toolbar Row 2 — table operations (only when cursor is in table) */}
          {inTable && (
            <div className="flex flex-wrap items-center gap-0.5 border-b bg-muted/20 px-3 py-1.5">
              {/* 区域选择：整行 / 整列（矩形选择直接鼠标拖过单元格即可） */}
              <button type="button" onClick={() => selectTableRow(editor)} className={btnClass()} title={t('selectRow')}><Rows3 size={16} /></button>
              <button type="button" onClick={() => selectTableColumn(editor)} className={btnClass()} title={t('selectColumn')}><Columns3 size={16} /></button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Row ops (Confluence-style custom icons) */}
              <button type="button" onClick={() => editor.chain().focus().addRowBefore().run()} className={btnClass()} title={t('addRowBefore')}><AddRowAboveIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().addRowAfter().run()} className={btnClass()} title={t('addRowAfter')}><AddRowBelowIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().deleteRow().run()} className={btnClass()} title={t('deleteRow')}><DeleteRowIcon /></button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Column ops (Confluence-style custom icons) */}
              <button type="button" onClick={() => editor.chain().focus().addColumnBefore().run()} className={btnClass()} title={t('addColumnBefore')}><AddColumnLeftIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()} className={btnClass()} title={t('addColumnAfter')}><AddColumnRightIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().deleteColumn().run()} className={btnClass()} title={t('deleteColumn')}><DeleteColumnIcon /></button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Merge / split */}
              <button type="button" onClick={() => editor.chain().focus().mergeCells().run()} className={btnClass()} title={t('mergeCells')}><MergeCellsIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().splitCell().run()} className={btnClass()} title={t('splitCell')}><SplitCellIcon /></button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Vertical alignment inside cell */}
              <button type="button" onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'top').run()} className={btnClass()} title={t('valignTop')}><CellAlignTopIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'middle').run()} className={btnClass()} title={t('valignMiddle')}><CellAlignMiddleIcon /></button>
              <button type="button" onClick={() => editor.chain().focus().setCellAttribute('verticalAlign', 'bottom').run()} className={btnClass()} title={t('valignBottom')}><CellAlignBottomIcon /></button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Header row / column toggle — 自定义：明确基于光标所在行/列 */}
              <button
                type="button"
                onClick={() => toggleHeaderAtCursor(editor, 'row')}
                className={btnClass()}
                title={t('toggleHeaderRow')}
              >
                <ToggleHeaderRowIcon />
              </button>
              <button
                type="button"
                onClick={() => toggleHeaderAtCursor(editor, 'column')}
                className={btnClass()}
                title={t('toggleHeaderColumn')}
              >
                <ToggleHeaderColumnIcon />
              </button>

              <div className="mx-1 h-5 w-px bg-border" />

              {/* Cell background color */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => { setShowCellBg(!showCellBg); setShowTextColor(false); setShowBgColor(false); setShowLink(false); setShowFontSize(false); }}
                  className={btnClass()}
                  title={t('tableBackground')}
                >
                  <PaintBucket size={16} />
                </button>
                {showCellBg && (
                  <div className="absolute left-0 top-full z-50 mt-1 flex flex-wrap gap-1 rounded border border-border bg-white p-2 shadow-lg dark:bg-slate-900" style={{ width: '180px' }}>
                    {BG_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setCellBg(c)}
                        className={`h-6 w-6 rounded border transition-transform hover:scale-110 ${
                          c === 'transparent' ? 'bg-[repeating-linear-gradient(45deg,#ccc_25%,transparent_25%,transparent_75%,#ccc_75%,#ccc_25%)]' : ''
                        }`}
                        style={c !== 'transparent' ? { backgroundColor: c } : {}}
                        title={c === 'transparent' ? t('clearColor') : c}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* 表格宽度：按比例缩放全部列宽，列宽相对比例保持不变 */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setShowTableWidth(!showTableWidth);
                    setShowTextColor(false);
                    setShowBgColor(false);
                    setShowLink(false);
                    setShowFontSize(false);
                    setShowCellBg(false);
                  }}
                  className={btnClass()}
                  title={t('tableWidth')}
                >
                  <MoveHorizontal size={16} />
                </button>
                {showTableWidth && (
                  <div className="absolute left-0 top-full z-50 mt-1 w-40 rounded border border-border bg-white p-2 shadow-lg dark:bg-slate-900">
                    <div className="mb-1 text-[11px] text-muted-foreground">{t('tableWidth')}</div>
                    <div className="flex flex-col gap-1">
                      <button
                        type="button"
                        onClick={() => { setTableWidth(editor, { ratio: 1 }); setShowTableWidth(false); }}
                        className="rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
                      >
                        {t('tableWidthFull')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setTableWidth(editor, { ratio: 0.75 }); setShowTableWidth(false); }}
                        className="rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
                      >
                        {t('tableWidth75')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setTableWidth(editor, { ratio: 0.5 }); setShowTableWidth(false); }}
                        className="rounded px-2 py-1 text-left text-xs text-foreground hover:bg-accent"
                      >
                        {t('tableWidth50')}
                      </button>
                    </div>
                    <div className="mt-1 flex items-center gap-1 border-t border-border pt-1">
                      <input
                        type="number"
                        value={tableWidthInput}
                        onChange={(e) => setTableWidthInput(e.target.value)}
                        placeholder={t('tableWidthPx')}
                        className="w-16 rounded border bg-background px-1 py-0.5 text-xs outline-none focus:ring-1 focus:ring-primary/30"
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter') return;
                          const px = parseInt(tableWidthInput, 10);
                          if (!Number.isFinite(px) || px <= 0) return;
                          setTableWidth(editor, { px });
                          setShowTableWidth(false);
                          setTableWidthInput('');
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const px = parseInt(tableWidthInput, 10);
                          if (!Number.isFinite(px) || px <= 0) return;
                          setTableWidth(editor, { px });
                          setShowTableWidth(false);
                          setTableWidthInput('');
                        }}
                        className="rounded bg-primary px-2 py-0.5 text-[11px] text-primary-foreground hover:bg-primary/90"
                      >
                        {c('confirm')}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button type="button" onClick={() => editor.chain().focus().deleteTable().run()} className={btnClass()} title={t('deleteTable')}><DeleteTableIcon /></button>
            </div>
          )}

          {/* Color picker: text color */}
          {showTextColor && (
            <div className="flex flex-wrap gap-1 border-b bg-card px-3 py-2">
              {FONT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className="h-6 w-6 rounded border transition-transform hover:scale-110"
                  style={{ backgroundColor: c }}
                  title={c}
                />
              ))}
            </div>
          )}

          {/* Color picker: background highlight */}
          {showBgColor && (
            <div className="flex flex-wrap gap-1 border-b bg-card px-3 py-2">
              {BG_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setBgColor(c)}
                  className={`h-6 w-6 rounded border transition-transform hover:scale-110 ${
                    c === 'transparent' ? 'bg-[repeating-linear-gradient(45deg,#ccc_25%,transparent_25%,transparent_75%,#ccc_75%,#ccc_25%)]' : ''
                  }`}
                  style={c !== 'transparent' ? { backgroundColor: c } : {}}
                  title={c === 'transparent' ? t('clearColor') : c}
                />
              ))}
            </div>
          )}

          {/* Link input */}
          {showLink && (
            <div className="flex items-center gap-2 border-b bg-card px-3 py-2">
              <input
                type="text"
                value={linkUrl}
                onChange={(e) => setLinkUrl(e.target.value)}
                placeholder={t('linkPlaceholder')}
                className="flex-1 rounded border bg-background px-3 py-1 text-sm outline-none focus:ring-2 focus:ring-primary/20"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && linkUrl.trim()) {
                    editor.chain().focus().setLink({ href: linkUrl.trim() }).run();
                    setShowLink(false);
                  }
                  if (e.key === 'Escape') setShowLink(false);
                }}
              />
              <button
                type="button"
                onClick={() => {
                  if (linkUrl.trim()) {
                    editor.chain().focus().setLink({ href: linkUrl.trim() }).run();
                    setShowLink(false);
                  }
                }}
                className="rounded bg-primary px-3 py-1 text-xs text-primary-foreground hover:bg-primary/90"
                disabled={!linkUrl.trim()}
              >
                {c('confirm')}
              </button>
              <button type="button" onClick={() => setShowLink(false)} className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent">
                {c('cancel')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Editor content */}
      <div className="flex-1 overflow-auto min-h-0">
        <EditorContent
          editor={editor}
          className="prose prose-sm max-w-none p-6 dark:prose-invert [&_.ProseMirror]:outline-none
            [&_.ProseMirror_h1]:text-3xl [&_.ProseMirror_h1]:font-bold [&_.ProseMirror_h1]:mt-6 [&_.ProseMirror_h1]:mb-4
            [&_.ProseMirror_h2]:text-2xl [&_.ProseMirror_h2]:font-semibold [&_.ProseMirror_h2]:mt-5 [&_.ProseMirror_h2]:mb-3
            [&_.ProseMirror_h3]:text-xl [&_.ProseMirror_h3]:font-semibold [&_.ProseMirror_h3]:mt-4 [&_.ProseMirror_h3]:mb-2
            [&_.ProseMirror_h4]:text-lg [&_.ProseMirror_h4]:font-semibold [&_.ProseMirror_h4]:mt-3 [&_.ProseMirror_h4]:mb-1
            [&_.ProseMirror_h5]:text-base [&_.ProseMirror_h5]:font-semibold [&_.ProseMirror_h5]:mt-2
            [&_.ProseMirror_h6]:text-sm [&_.ProseMirror_h6]:font-semibold [&_.ProseMirror_h6]:mt-2
            [&_.ProseMirror_p]:mb-2 [&_.ProseMirror_ul]:list-disc [&_.ProseMirror_ul]:pl-6 [&_.ProseMirror_ol]:list-decimal [&_.ProseMirror_ol]:pl-6
            [&_.ProseMirror_a]:text-blue-600 [&_.ProseMirror_a]:underline [&_.ProseMirror_a]:cursor-pointer [&_.ProseMirror_a]:hover:text-blue-800
            [&_.ProseMirror_img]:max-w-full [&_.ProseMirror_img]:h-auto [&_.ProseMirror_img]:rounded-lg [&_.ProseMirror_img]:my-2 [&_.ProseMirror_img]:shadow-sm
            [&_.ProseMirror_table]:w-full [&_.ProseMirror_table]:border-collapse [&_.ProseMirror_table]:border
            [&_.ProseMirror_th]:border [&_.ProseMirror_th]:bg-muted [&_.ProseMirror_th]:px-3 [&_.ProseMirror_th]:py-2 [&_.ProseMirror_th]:text-left [&_.ProseMirror_th]:font-semibold
            [&_.ProseMirror_td]:border [&_.ProseMirror_td]:px-3 [&_.ProseMirror_td]:py-2 [&_.ProseMirror_td]:align-top
            [&_.ProseMirror_.column-resize-handle]:absolute [&_.ProseMirror_.column-resize-handle]:right-[-2px] [&_.ProseMirror_.column-resize-handle]:top-0 [&_.ProseMirror_.column-resize-handle]:bottom-0 [&_.ProseMirror_.column-resize-handle]:w-2 [&_.ProseMirror_.column-resize-handle]:cursor-col-resize [&_.ProseMirror_.column-resize-handle]:bg-primary/20 [&_.ProseMirror_.column-resize-handle]:hover:bg-primary/60
            [&_.ProseMirror_.column-resize-handle]:before:content-['⇔'] [&_.ProseMirror_.column-resize-handle]:before:absolute [&_.ProseMirror_.column-resize-handle]:before:-left-[3px] [&_.ProseMirror_.column-resize-handle]:before:-top-4 [&_.ProseMirror_.column-resize-handle]:before:text-[10px] [&_.ProseMirror_.column-resize-handle]:before:text-primary
            [&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left
            [&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0
            [&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none
            [&_.ProseMirror_p.is-editor-empty:first-child::before]:text-muted-foreground
            [&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]"
        />
      </div>
    </div>
  );
}