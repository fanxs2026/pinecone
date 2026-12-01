/**
 * 表格增强扩展（2026-11-30）
 *
 * 解决的四个问题：
 * 1) 列宽互相牵连 —— prosemirror-tables 拖拽时只给「被拖那一列」写 colwidth，
 *    其余列没有宽度 → 浏览器 auto layout 会重新分配剩余空间，看起来就是
 *    「调一列，别的列也跟着动」。这里改成「全列固化 + table-layout: fixed」：
 *    拖 A 列时 B/C 纹丝不动，表格总宽随列宽变化。
 * 2) 表头背景色改不了 —— Tiptap 的 TableHeader 本身没有 backgroundColor 属性，
 *    setCellAttribute 会静默失败（TableCell 之前单独扩展过，TableHeader 漏了）。
 * 3) 表格宽度不可设定 —— 提供按比例缩放全部列宽的命令（满宽/75%/50%/自定义 px）。
 * 4) 无法按整行/整列选择 —— 提供 selectTableRow / selectTableColumn。
 *
 * 注意：本文件刻意不 import '@tiptap/pm/*'。该包是 @tiptap/extension-table 的
 * 嵌套依赖，没有提升到 apps/frontend/node_modules，直接 import 会在打包时解析失败。
 * 因此全部能力只依赖 Tiptap 内置命令（setCellSelection）与节点/DOM 遍历。
 */
import { Table, TableCell, TableHeader, TableView } from '@tiptap/extension-table';
import type { Editor } from '@tiptap/react';

/** 单元格最小宽度（px），防止拖到不可用的宽度 */
const MIN_COLUMN_WIDTH = 48;

/* ------------------------------------------------------------------ *
 * 节点遍历助手
 * ------------------------------------------------------------------ */

type AnyNode = {
  type: {
    name: string;
    create: (attrs: Record<string, unknown>, content: unknown, marks?: unknown) => AnyNode;
  };
  attrs: Record<string, any>;
  content: unknown;
  marks: unknown;
  nodeSize: number;
  firstChild: AnyNode | null;
  forEach: (fn: (child: AnyNode, offset: number, index: number) => void) => void;
};

/** 首行每个 cell 都带完整 colwidth 数组才算「全列固化」 */
function allColumnsFixed(node: AnyNode | null | undefined): boolean {
  const row = node?.firstChild;
  if (!row) return false;
  let fixed = true;
  row.forEach((cell) => {
    const colspan = cell.attrs.colspan || 1;
    const colwidth = cell.attrs.colwidth;
    if (!Array.isArray(colwidth) || colwidth.length < colspan) {
      fixed = false;
      return;
    }
    for (let i = 0; i < colspan; i += 1) {
      if (!colwidth[i]) {
        fixed = false;
        return;
      }
    }
  });
  return fixed;
}

/** 从节点属性读列宽（按 colspan 展开） */
function columnWidthsOf(node: AnyNode): number[] {
  const row = node.firstChild;
  if (!row) return [];
  const widths: number[] = [];
  row.forEach((cell) => {
    const colspan = cell.attrs.colspan || 1;
    const colwidth = Array.isArray(cell.attrs.colwidth) ? cell.attrs.colwidth : [];
    for (let i = 0; i < colspan; i += 1) {
      widths.push(Number(colwidth[i]) || 0);
    }
  });
  return widths;
}

/** 把列宽写回表格所有行（每一行的 cell 都带上 colwidth，与 prosemirror-tables 行为一致） */
function applyColumnWidths(tr: any, tablePos: number, table: AnyNode, widths: number[]): void {
  let rowPos = tablePos + 1;
  table.forEach((row) => {
    let col = 0;
    const cells: AnyNode[] = [];
    row.forEach((cell) => {
      const colspan = cell.attrs.colspan || 1;
      const slice = widths.slice(col, col + colspan).map((w) => Math.max(MIN_COLUMN_WIDTH, Math.round(w || 0)));
      cells.push(
        cell.type.create(
          { ...cell.attrs, colwidth: slice.length ? slice : cell.attrs.colwidth },
          cell.content,
          cell.marks,
        ),
      );
      col += colspan;
    });
    tr.replaceWith(rowPos, rowPos + row.nodeSize, row.type.create(row.attrs, cells));
    rowPos += row.nodeSize;
  });
}

/* ------------------------------------------------------------------ *
 * DOM 测量
 * ------------------------------------------------------------------ */

function tableElementAt(editor: Editor, tablePos: number): HTMLTableElement | null {
  const dom = editor.view.nodeDOM(tablePos) as HTMLElement | null;
  if (!dom) return null;
  if (dom.tagName === 'TABLE') return dom as HTMLTableElement;
  return dom.querySelector('table');
}

/** 读首行单元格的实际像素宽度（colspan 平摊到各列） */
function measureColumnWidths(tableEl: HTMLTableElement): number[] {
  const row = tableEl.querySelector('tbody > tr') ?? tableEl.querySelector('tr');
  if (!row) return [];
  const widths: number[] = [];
  Array.from(row.children).forEach((cell) => {
    const colspan = (cell as HTMLTableCellElement).colSpan || 1;
    const width = (cell as HTMLElement).getBoundingClientRect().width || 0;
    const per = Math.max(MIN_COLUMN_WIDTH, Math.round(width / colspan));
    for (let i = 0; i < colspan; i += 1) widths.push(per);
  });
  return widths;
}

/** 编辑区可用内容宽（扣掉 ProseMirror 的左右 padding） */
function contentWidth(editor: Editor): number {
  const dom = editor.view.dom as HTMLElement;
  const style = window.getComputedStyle(dom);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(240, dom.clientWidth - padding);
}

/* ------------------------------------------------------------------ *
 * 选区助手
 * ------------------------------------------------------------------ */

function currentTableCtx(editor: Editor): { table: AnyNode; tablePos: number } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'table') {
      return { table: $from.node(depth) as AnyNode, tablePos: $from.before(depth) };
    }
  }
  return null;
}

function currentCellCtx(editor: Editor): { cell: AnyNode; row: AnyNode; rowDepth: number } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const name = $from.node(depth).type.name;
    if (name === 'tableCell' || name === 'tableHeader') {
      const rowDepth = depth - 1;
      const row = $from.node(rowDepth);
      if (row.type.name !== 'tableRow') return null;
      return { cell: $from.node(depth) as AnyNode, row: row as AnyNode, rowDepth };
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 对外命令
 * ------------------------------------------------------------------ */

/**
 * 把所有「还没有列宽」的表格按当前 DOM 实际宽度固化。
 * 老数据（db push 前插入的表格 / 从 HTML 粘贴进来的表格）没有 colwidth，
 * 必须先固化才能进入 fixed 布局，否则列会被压到最小宽度。
 */
export function normalizeTableWidths(editor: Editor): boolean {
  const { state } = editor;
  const tables: { pos: number; node: AnyNode }[] = [];
  state.doc.descendants((node: any, pos: number) => {
    if (node.type.name === 'table') {
      tables.push({ pos, node: node as AnyNode });
      return false;
    }
    return true;
  });
  if (!tables.length) return false;

  const tr = state.tr;
  let changed = false;
  // 倒序处理，避免前一个表格的改动影响后面表格的位置计算
  for (let i = tables.length - 1; i >= 0; i -= 1) {
    const { pos, node } = tables[i];
    if (allColumnsFixed(node)) continue;
    const el = tableElementAt(editor, pos);
    if (!el) continue;
    const widths = measureColumnWidths(el);
    if (!widths.length) continue;
    applyColumnWidths(tr, pos, node, widths);
    changed = true;
  }
  if (!changed) return false;
  editor.view.dispatch(tr);
  return true;
}

/**
 * 设定当前表格宽度。
 * - ratio：相对编辑区可用宽度的比例（1 = 满宽，0.75 / 0.5）
 * - px：直接给像素总宽
 * 内部按比例缩放所有列宽，列宽相对比例保持不变。
 */
export function setTableWidth(editor: Editor, target: { ratio?: number; px?: number }): boolean {
  // 先固化（若表格还没有列宽），再基于固化后的数据缩放
  normalizeTableWidths(editor);

  const ctx = currentTableCtx(editor);
  if (!ctx) return false;

  const widths = columnWidthsOf(ctx.table).filter((w) => w > 0);
  if (!widths.length) return false;

  const total = widths.reduce((sum, w) => sum + w, 0);
  if (!total) return false;

  const wanted = target.px && target.px > 0
    ? Math.round(target.px)
    : Math.round(contentWidth(editor) * (target.ratio ?? 1));
  const scale = wanted / total;
  const next = widths.map((w) => Math.max(MIN_COLUMN_WIDTH, Math.round(w * scale)));

  const tr = editor.state.tr;
  applyColumnWidths(tr, ctx.tablePos, ctx.table, next);
  editor.view.dispatch(tr);
  return true;
}

/** 选中光标所在整行（含表头行） */
export function selectTableRow(editor: Editor): boolean {
  const cellCtx = currentCellCtx(editor);
  if (!cellCtx) return false;
  const { $from } = editor.state.selection;
  const rowPos = $from.before(cellCtx.rowDepth);
  let firstPos = 0;
  let lastPos = 0;
  cellCtx.row.forEach((_child, offset) => {
    const pos = rowPos + 1 + offset;
    if (!firstPos) firstPos = pos;
    lastPos = pos;
  });
  if (!firstPos) return false;
  return editor.chain().focus().setCellSelection({ anchorCell: firstPos, headCell: lastPos }).run();
}

/**
 * 选中光标所在整列。
 * 通过「首行该列的 cell」与「末行该列的 cell」两端确定矩形区域，
 * 由 CellSelection 自己补齐中间部分（含被合并单元格覆盖的区域）。
 * 说明：表格含 rowspan 跨行合并时，末行的列索引可能有偏差，
 * 此时退化为选中末行最后一个单元格所在位置，不影响主流程。
 */
export function selectTableColumn(editor: Editor): boolean {
  const cellCtx = currentCellCtx(editor);
  const tableCtx = currentTableCtx(editor);
  if (!cellCtx || !tableCtx) return false;

  // 光标所在单元格的列索引 = 同一行中它前面所有 cell 的 colspan 之和
  let colIndex = 0;
  let hit = false;
  cellCtx.row.forEach((child) => {
    if (hit) return;
    if (child === cellCtx.cell) {
      hit = true;
      return;
    }
    colIndex += child.attrs.colspan || 1;
  });

  const firstRow = tableCtx.table.firstChild;
  if (!firstRow) return false;
  const firstRowStart = tableCtx.tablePos + 1;

  const cellAtColumn = (row: AnyNode, rowStart: number): number | null => {
    let cursor = 0;
    let found: number | null = null;
    row.forEach((child, offset) => {
      if (found !== null) return;
      const colspan = child.attrs.colspan || 1;
      if (colIndex >= cursor && colIndex < cursor + colspan) found = rowStart + 1 + offset;
      cursor += colspan;
    });
    return found;
  };

  const topPos = cellAtColumn(firstRow, firstRowStart);
  if (topPos === null) return false;

  // 收集所有行的起始位置，取最后一行的同列单元格
  const rows: { node: AnyNode; start: number }[] = [];
  tableCtx.table.forEach((row, offset) => {
    rows.push({ node: row, start: firstRowStart + offset });
  });
  const lastRowEntry = rows[rows.length - 1];
  let bottomPos = topPos;
  if (lastRowEntry) {
    bottomPos = cellAtColumn(lastRowEntry.node, lastRowEntry.start)
      ?? lastRowEntry.start + 1;
  }

  if (bottomPos === topPos) {
    // 单行表格：选中该行即为整列
    return selectTableRow(editor);
  }
  return editor.chain().focus().setCellSelection({ anchorCell: topPos, headCell: bottomPos }).run();
}

/* ------------------------------------------------------------------ *
 * 自定义 TableView：全列固化时启用 table-layout: fixed
 * ------------------------------------------------------------------ */

class FixedTableView extends TableView {
  constructor(
    node: any,
    cellMinWidth: number,
    view?: any,
    htmlAttributes?: Record<string, unknown>,
  ) {
    super(node, cellMinWidth, view, htmlAttributes);
    this.syncTableLayout();
  }

  update(node: any): boolean {
    const ok = super.update(node);
    if (ok) this.syncTableLayout();
    return ok;
  }

  private syncTableLayout(): void {
    if (!this.table) return;
    // fixed 布局下浏览器严格按 col 宽度分配，拖一列不会牵动其他列。
    // 未固化的表格必须保持 auto，否则列会被压到 min-width。
    this.table.style.tableLayout = allColumnsFixed(this.node as unknown as AnyNode) ? 'fixed' : '';
  }
}

/* ------------------------------------------------------------------ *
 * 扩展本体
 * ------------------------------------------------------------------ */

/** 与 TableCell 对齐：补 backgroundColor / verticalAlign（Tiptap 原生没有） */
function buildCellAttributes(parent: Record<string, unknown> | undefined) {
  return {
    ...(parent ?? {}),
    backgroundColor: {
      default: null,
      parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
      renderHTML: (attrs: Record<string, unknown>) =>
        attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
    },
    verticalAlign: {
      default: null,
      parseHTML: (el: HTMLElement) => el.style.verticalAlign || null,
      renderHTML: (attrs: Record<string, unknown>) =>
        attrs.verticalAlign ? { style: `vertical-align: ${attrs.verticalAlign}` } : {},
    },
  };
}

export const EditorTableCell = TableCell.extend({
  addAttributes() {
    return buildCellAttributes(this.parent?.());
  },
});

export const EditorTableHeader = TableHeader.extend({
  addAttributes() {
    return buildCellAttributes(this.parent?.());
  },
});

/**
 * 给 colgroup 的每个 col 补一个 `width` 属性。
 * Tiptap 的 createColGroup 只输出 `style="width: 120px"`，但解析端
 * （parseColgroupWidth）读的是 `<col width="120">` —— 不补这一手，
 * HTML 往返（评论存 HTML 后再次编辑 / 复制粘贴表格）列宽会全部丢失。
 */
function withColWidthAttributes(colgroupSpec: unknown): unknown {
  if (!Array.isArray(colgroupSpec)) return colgroupSpec;
  const [tag, attrs, ...cols] = colgroupSpec as [string, Record<string, unknown>, ...unknown[]];
  const patched = cols.map((col) => {
    if (!Array.isArray(col)) return col;
    const [colTag, colAttrs] = col as [string, Record<string, unknown> | undefined];
    const style = String(colAttrs?.style ?? '');
    // 只取真正的 width，不能匹配 min-width（未固化的列用的是 min-width: 48px）
    const matched = /(?<!min-)width:\s*(\d+(?:\.\d+)?)px/.exec(style);
    if (!matched) return col;
    return [colTag, { ...colAttrs, width: Math.round(parseFloat(matched[1])) }];
  });
  return [tag, attrs, ...patched];
}

export const EditorTable = Table.extend({
  addOptions() {
    const parent = this.parent?.();
    return {
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      resizable: true,
      renderWrapper: parent?.renderWrapper ?? false,
      handleWidth: parent?.handleWidth ?? 5,
      cellMinWidth: MIN_COLUMN_WIDTH,
      View: FixedTableView,
      lastColumnResizable: true,
      allowTableNodeSelection: parent?.allowTableNodeSelection ?? false,
    };
  },
  renderHTML({ node, HTMLAttributes }: { node: any; HTMLAttributes: Record<string, unknown> }) {
    const spec = this.parent?.({ node, HTMLAttributes }) as unknown;
    if (!Array.isArray(spec)) return spec as never;
    const [tag, attrs, colgroupSpec, ...tail] = spec as [string, Record<string, any>, unknown, ...unknown[]];
    const fixed = allColumnsFixed(node as AnyNode);
    const style = fixed
      ? (attrs?.style ? `${attrs.style}; table-layout: fixed` : 'table-layout: fixed')
      : attrs?.style;
    // 只读端（评论 / KB 只读 / 导出）靠 inline style 保留固定列宽
    return [tag, { ...attrs, style }, withColWidthAttributes(colgroupSpec), ...tail] as never;
  },
});
