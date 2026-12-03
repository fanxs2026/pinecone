import { inflateRawSync } from 'zlib';
import { buildDocx, createZip, type DocxBlock } from './docx';
import { markdownToBlocks } from './markdown';

/**
 * DOCX 生成器回归（2026-12-03）：零依赖 ZIP32 + WordprocessingML。
 * 这里自己解一遍 ZIP（本地头 + inflateRaw + CRC 校验），确保产出的 .docx
 * 在结构上真的是合法 OOXML 包，而不是"看起来像 zip"。
 */

interface ReadEntry {
  name: string;
  data: Buffer;
  crcOk: boolean;
}

function readZip(buf: Buffer): ReadEntry[] {
  const entries: ReadEntry[] = [];
  const eocdOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocdOffset < 0) throw new Error('EOCD not found');
  const count = buf.readUInt16LE(eocdOffset + 10);
  let offset = buf.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(offset)).toBe(0x02014b50);
    const method = buf.readUInt16LE(offset + 10);
    const crc = buf.readUInt32LE(offset + 16);
    const compSize = buf.readUInt32LE(offset + 20);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');

    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(comp) : comp;
    const table = (() => {
      const t = new Int32Array(256);
      for (let k = 0; k < 256; k++) {
        let c = k;
        for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[k] = c;
      }
      return t;
    })();
    let c = 0xffffffff;
    for (const byte of data) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    entries.push({ name, data, crcOk: ((c ^ 0xffffffff) >>> 0) === crc });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

describe('DOCX 生成器', () => {
  it('ZIP 结构合法：条目齐全、deflate 可解、CRC 校验通过', () => {
    const zip = createZip([
      { name: 'a.txt', data: Buffer.from('hello pinecone') },
      { name: 'dir/b.xml', data: Buffer.from('<x>测试</x>') },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['a.txt', 'dir/b.xml']);
    expect(entries[0].data.toString()).toBe('hello pinecone');
    expect(entries[1].data.toString()).toBe('<x>测试</x>');
    expect(entries.every((e) => e.crcOk)).toBe(true);
  });

  it('docx 包含 document.xml 与 content-types，且块被正确写出', () => {
    const blocks: DocxBlock[] = [
      { type: 'title', text: '季度评审' },
      { type: 'meta', text: '生成时间：2026-12-03' },
      { type: 'h1', text: '一、总览' },
      { type: 'p', text: '包含 <特殊字符> & 引号' },
      { type: 'bullet', text: '要点一' },
      { type: 'table', rows: [['发布', '通过率'], ['v1.2', '75%']] },
      { type: 'pagebreak' },
    ];
    const docx = buildDocx(blocks);
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    const entries = readZip(docx);
    const names = entries.map((e) => e.name);
    expect(names).toEqual(
      expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'docProps/core.xml']),
    );
    const xml = entries.find((e) => e.name === 'word/document.xml')!.data.toString('utf8');
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('&lt;特殊字符&gt; &amp; 引号');
    expect(xml).toContain('w:type="page"');
    expect(xml).toContain('季度评审');
    // 表格单元格数 = 2 列 × 2 行
    expect((xml.match(/<w:tc>/g) ?? []).length).toBe(4);
  });

  it('XML 控制字符被清洗，不破坏文档', () => {
    const docx = buildDocx([{ type: 'p', text: '坏字符\u0000\u0007结尾' }]);
    const xml = readZip(docx).find((e) => e.name === 'word/document.xml')!.data.toString('utf8');
    expect(xml).not.toContain('\u0000');
    expect(xml).toContain('坏字符结尾');
  });
});

describe('Markdown → DOCX 块', () => {
  const md = [
    '# 示例工作区 执行摘要',
    '',
    '> 生成时间：2026-12-03 10:00 ｜ 统计窗口：近 30 天',
    '',
    '## 一、进展概览',
    '',
    '- 统计窗口：近 30 天',
    '- 任务完成：8 / 10（80%）',
    '',
    '| 迭代 | 完成率 |',
    '| --- | --- |',
    '| Sprint 24 | 80% |',
    '',
    '### 子标题',
    '正文段落，含 **加粗** 与 `code`。',
  ].join('\n');

  it('解析标题/引用/列表/表格/段落', () => {
    const blocks = markdownToBlocks(md);
    expect(blocks[0]).toEqual({ type: 'title', text: '示例工作区 执行摘要' });
    expect(blocks[1].type).toBe('meta');
    expect(blocks.some((b) => b.type === 'h2' && b.text === '一、进展概览')).toBe(true);
    expect(blocks.filter((b) => b.type === 'bullet')).toHaveLength(2);
    const table = blocks.find((b) => b.type === 'table');
    expect(table?.rows).toEqual([
      ['迭代', '完成率'],
      ['Sprint 24', '80%'],
    ]);
    const para = blocks.find((b) => b.type === 'p' && b.text?.includes('正文段落'));
    expect(para?.text).toBe('正文段落，含 加粗 与 code。');
    expect(blocks.some((b) => b.type === 'h3' && b.text === '子标题')).toBe(true);
  });

  it('空输入返回空块列表', () => {
    expect(markdownToBlocks('')).toEqual([]);
  });
});
