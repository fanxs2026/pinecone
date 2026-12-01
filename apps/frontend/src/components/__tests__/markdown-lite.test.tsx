import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownLite } from '@/components/markdown-lite';

/**
 * MarkdownLite 真实渲染测试（2026-12-01）。
 *
 * 用 react-dom/server 把组件渲染成 HTML 字符串，验证的是**真实组件输出**，
 * 不是复制一份解析逻辑——重点覆盖：
 *   1. XSS：模型/文档里的恶意标记必须只当文本（组件不用 dangerouslySetInnerHTML）
 *   2. 结构：标题/列表/表格/代码块是否渲染成对应标签
 *   3. 超长保护：超过 200,000 字符时降级为纯文本
 */
const html = (md: string) => renderToStaticMarkup(<MarkdownLite content={md} />);

describe('MarkdownLite — XSS 防护', () => {
  it('script 标签输出为转义文本，不产生可执行节点', () => {
    const out = html('正常 <script>alert(1)</script> 结尾');
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });

  it('img onerror 不会渲染成 img 标签', () => {
    const out = html('看图 <img src=x onerror=alert(1)>');
    expect(out).not.toContain('<img');
    expect(out).toContain('&lt;img');
  });

  it('javascript: 伪协议不生成链接', () => {
    const out = html('[点我](javascript:alert(1))');
    expect(out).not.toContain('<a ');
    expect(out).toContain('点我');
  });

  it('data: 伪协议不生成链接', () => {
    const out = html('[x](data:text/html;base64,PHNjcmlwdD4=)');
    expect(out).not.toContain('<a ');
  });

  it('正常 https 链接生成带 noopener 的 a 标签', () => {
    const out = html('见 [文档](https://example.com/a)');
    expect(out).toContain('<a ');
    expect(out).toContain('href="https://example.com/a"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('target="_blank"');
  });

  it('粗体内部的 script 仍是文本', () => {
    const out = html('**<script>alert(1)</script>**');
    expect(out).not.toContain('<script>');
    expect(out).toContain('<strong');
    expect(out).toContain('&lt;script&gt;');
  });

  it('HTML 实体不被解码', () => {
    const out = html('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).not.toContain('<script>');
  });
});

describe('MarkdownLite — 结构渲染', () => {
  it('标题按级别渲染', () => {
    const out = html('## 二级标题\n\n### 三级标题');
    expect(out).toContain('<h2'); // md 的 ## → h2
    expect(out).toContain('二级标题');
    expect(out).toContain('<h3');
    expect(out).toContain('三级标题');
  });

  it('无序与有序列表', () => {
    const out = html('- 甲\n- 乙\n\n1. 一\n2. 二');
    expect(out).toContain('<ul');
    expect(out).toContain('<ol');
    expect(out.match(/<li/g)?.length).toBe(4);
  });

  it('表格渲染出 table/th/td', () => {
    const out = html('| 字段 | 说明 |\n| --- | --- |\n| 名称 | 必填 |');
    expect(out).toContain('<table');
    expect(out).toContain('<th');
    expect(out).toContain('<td');
    expect(out).toContain('名称');
    expect(out).toContain('必填');
  });

  it('代码块与行内代码', () => {
    const out = html('```sql\nSELECT 1;\n```\n\n以及 `inline` 代码');
    expect(out).toContain('<pre');
    expect(out).toContain('SELECT 1;');
    expect(out).toContain('<code');
    expect(out).toContain('inline');
  });

  it('分隔线', () => {
    expect(html('---')).toContain('<hr');
  });

  it('空内容渲染为空字符串（不抛错）', () => {
    expect(html('')).toBe('');
  });

  it('纯空白内容不报错', () => {
    expect(() => html('   \n\n  ')).not.toThrow();
  });
});

describe('MarkdownLite — 超长内容保护（本轮新增）', () => {
  const LIMIT = 200_000;

  it('恰好等于上限时仍然正常解析', () => {
    // 构造刚好 200,000 字符、且含 markdown 结构的内容
    const head = '## 标题\n\n';
    const body = 'x'.repeat(LIMIT - head.length);
    const out = html(head + body);
    expect(out).toContain('<h2'); // 正常解析路径
    expect(out).not.toContain('内容过长');
  });

  it('超过上限时降级为纯文本并提示', () => {
    const out = html('## 标题\n\n' + 'x'.repeat(LIMIT + 10));
    expect(out).toContain('内容过长');
    expect(out).toContain('200,000');
    expect(out).not.toContain('<h2'); // 未走解析路径
  });

  it('降级后仍保留内容前段（不丢信息）', () => {
    const out = html('重要开头：' + 'x'.repeat(LIMIT + 10));
    expect(out).toContain('重要开头');
  });
});
