import { deflateRawSync } from 'zlib';

/**
 * 零依赖 DOCX 生成器（2026-12-03）。
 *
 * 背景：backend 没有 docx / jszip 依赖（pnpm 安装在该环境不可靠），
 * 而 Word 文档本质是「若干 XML + 一个 ZIP」。这里自建最小 ZIP32 写入器
 * （deflateRaw + CRC32）与 WordprocessingML 生成器，避免为一个导出功能引入重依赖。
 *
 * 支持块类型：title / meta / h1 / h2 / h3 / p / bullet / tocItem / table / pagebreak。
 */

export type DocxBlockType =
  | 'title'
  | 'meta'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'p'
  | 'bullet'
  | 'tocItem'
  | 'table'
  | 'pagebreak';

export interface DocxBlock {
  type: DocxBlockType;
  text?: string;
  depth?: number;
  rows?: string[][];
}

// ---------------- ZIP32 写入 ----------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0xf) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

/** 生成 ZIP（deflate 压缩、无 ZIP64——知识库导出量级远低于 4GB/65535 条） */
export function createZip(entries: ZipEntry[], now: Date = new Date()): Buffer {
  const { time, date } = dosDateTime(now);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const compressed = deflateRawSync(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(locals), centralBuf, eocd]);
}

// ---------------- WordprocessingML ----------------

function escapeXml(input: string): string {
  return String(input ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const FONTS = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei" w:cs="Calibri"/>';

function run(text: string, opts: { bold?: boolean; size?: number; color?: string; italic?: boolean } = {}): string {
  const props =
    FONTS +
    (opts.bold ? '<w:b/><w:bCs/>' : '') +
    (opts.italic ? '<w:i/>' : '') +
    (opts.color ? `<w:color w:val="${opts.color}"/>` : '') +
    (opts.size ? `<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>` : '');
  // 文本可能含换行，拆成 w:br
  const parts = String(text ?? '').split('\n');
  const inner = parts
    .map((part, i) => (i === 0 ? '' : '<w:br/>') + `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`)
    .join('');
  return `<w:r><w:rPr>${props}</w:rPr>${inner}</w:r>`;
}

function para(
  content: string,
  opts: {
    align?: 'center' | 'left';
    before?: number;
    after?: number;
    line?: number;
    indent?: number;
    keepNext?: boolean;
  } = {},
): string {
  const pPr =
    '<w:pPr>' +
    (opts.keepNext ? '<w:keepNext/>' : '') +
    `<w:spacing w:before="${opts.before ?? 0}" w:after="${opts.after ?? 90}" w:line="${opts.line ?? 300}" w:lineRule="auto"/>` +
    (opts.indent ? `<w:ind w:left="${opts.indent}"/>` : '') +
    (opts.align === 'center' ? '<w:jc w:val="center"/>' : '') +
    '</w:pPr>';
  return `<w:p>${pPr}${content}</w:p>`;
}

function tableXml(rows: string[][]): string {
  if (!rows.length) return '';
  const colCount = Math.max(...rows.map((r) => r.length), 1);
  // A4 正文宽约 9026 twips（页边距 1440）
  const colWidth = Math.floor(9026 / colCount);
  const borders =
    '<w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9CDD4"/>`)
      .join('') +
    '</w:tblBorders>';
  const tblPr =
    `<w:tblPr><w:tblW w:w="5000" w:type="pct"/>${borders}` +
    '<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>';
  const grid = `<w:tblGrid>${Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')}</w:tblGrid>`;
  const body = rows
    .map((row, rowIndex) => {
      const cells = Array.from({ length: colCount }, (_, i) => {
        const value = row[i] ?? '';
        const isHeader = rowIndex === 0;
        const cellPara = para(run(value, { bold: isHeader, size: 20 }), { after: 0, line: 240 });
        const shade = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>' : '';
        return `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shade}<w:vAlign w:val="center"/></w:tcPr>${cellPara}</w:tc>`;
      }).join('');
      const headerFlag = rowIndex === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
      return `<w:tr>${headerFlag}${cells}</w:tr>`;
    })
    .join('');
  return `<w:tbl>${tblPr}${grid}${body}</w:tbl>` + para('', { after: 60 });
}

function blockXml(block: DocxBlock): string {
  switch (block.type) {
    case 'title':
      return para(run(block.text ?? '', { bold: true, size: 40 }), { align: 'center', before: 0, after: 200 });
    case 'meta':
      return para(run(block.text ?? '', { size: 18, color: '6B7280', italic: true }), { after: 120 });
    case 'h1':
      return para(run(block.text ?? '', { bold: true, size: 32 }), { before: 240, after: 120, keepNext: true });
    case 'h2':
      return para(run(block.text ?? '', { bold: true, size: 26 }), { before: 180, after: 100, keepNext: true });
    case 'h3':
      return para(run(block.text ?? '', { bold: true, size: 22 }), { before: 140, after: 80, keepNext: true });
    case 'bullet':
      return para(run('• ' + (block.text ?? ''), { size: 21 }), { indent: 360, after: 60 });
    case 'tocItem':
      return para(run(block.text ?? '', { size: 21 }), { indent: 200 + (block.depth ?? 0) * 240, after: 40 });
    case 'table':
      return tableXml(block.rows ?? []);
    case 'pagebreak':
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    case 'p':
    default:
      return para(run(block.text ?? '', { size: 21 }), {});
  }
}

/** 生成 docx 文件内容 */
export function buildDocx(blocks: DocxBlock[], now: Date = new Date()): Buffer {
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<w:body>' +
    blocks.map(blockXml).join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>' +
    '</w:sectPr>' +
    '</w:body></w:document>';

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>';

  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
    '</Relationships>';

  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const coreProps =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:creator>Pinecone</dc:creator>' +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${iso}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${iso}</dcterms:modified>` +
    '</cp:coreProperties>';

  const appProps =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<Application>Pinecone</Application></Properties>';

  return createZip(
    [
      { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
      { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
      { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
      { name: 'docProps/core.xml', data: Buffer.from(coreProps, 'utf8') },
      { name: 'docProps/app.xml', data: Buffer.from(appProps, 'utf8') },
    ],
    now,
  );
}
