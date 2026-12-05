import { Injectable, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { executePluginFunction } from './plugin-runtime';
import { kbDocxExportPlugin } from './plugins/kb-docx-export.plugin';
import { buildDocx, type DocxBlock } from './docx';

/** 单次导出上限：页面数 / 单页正文长度（避免一次请求生成超大文件与超长事务） */
const MAX_PAGES = 800;
const MAX_CHARS_PER_PAGE = 60_000;

interface PageRow {
  id: string;
  parentId: string | null;
  title: string;
  status: string;
  sortOrder: number;
  contentText: string | null;
  updatedAt: Date;
  authorName: string | null;
}

interface Manuscript {
  title: string;
  pageCount: number;
  blocks: DocxBlock[];
}

/**
 * 知识库 DOCX 导出插件（kb-docx-export）的宿主侧服务（2026-12-03）。
 * 宿主：取页面树 + 排序 + 调插件组装 + OOXML 打包；插件：分级/目录/正文切块。
 */
@Injectable()
export class KbExportService {
  constructor(private prisma: PrismaService) {}

  private async isInstalled(workspaceId: string): Promise<boolean> {
    const row = await this.prisma.installedPlugin.findUnique({
      where: { workspaceId_pluginId: { workspaceId, pluginId: kbDocxExportPlugin.id } },
      select: { id: true },
    });
    return !!row;
  }

  /** 导出对话框用：空间列表 + 页面数 */
  async spaces(workspaceId: string) {
    const [spaces, counts] = await Promise.all([
      this.prisma.kbSpace.findMany({
        where: { workspaceId, deletedAt: null },
        select: { id: true, name: true, description: true, updatedAt: true },
        orderBy: { sortOrder: 'asc' },
      }),
      this.prisma.kbPage.groupBy({
        by: ['spaceId'],
        where: { workspaceId, deletedAt: null, spaceId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const countMap = new Map(counts.map((c) => [c.spaceId as string, c._count._all]));
    return {
      installed: await this.isInstalled(workspaceId),
      spaces: spaces.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        pageCount: countMap.get(s.id) ?? 0,
        updatedAt: s.updatedAt,
      })),
    };
  }

  /** 按 parentId 做深度优先排序并标注层级（页面树可能乱序/有孤儿） */
  private orderPages(rows: PageRow[]): (PageRow & { depth: number })[] {
    const children = new Map<string | null, PageRow[]>();
    const ids = new Set(rows.map((r) => r.id));
    for (const row of rows) {
      // 父节点不在本次集合内（已被删除或跨空间）→ 视为根
      const parent = row.parentId && ids.has(row.parentId) ? row.parentId : null;
      const list = children.get(parent) ?? [];
      list.push(row);
      children.set(parent, list);
    }
    for (const list of children.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
    }

    const ordered: (PageRow & { depth: number })[] = [];
    const seen = new Set<string>();
    const walk = (parent: string | null, depth: number) => {
      for (const page of children.get(parent) ?? []) {
        if (seen.has(page.id)) continue; // 防环
        seen.add(page.id);
        ordered.push({ ...page, depth });
        walk(page.id, depth + 1);
      }
    };
    walk(null, 0);
    // 兜底：未被遍历到的（环内节点）追加在末尾
    for (const row of rows) {
      if (!seen.has(row.id)) ordered.push({ ...row, depth: 0 });
    }
    return ordered;
  }

  async export(
    workspaceId: string,
    spaceId: string,
    options: { includeContent?: boolean; includeArchived?: boolean } = {},
    role?: string,
  ): Promise<{ buffer: Buffer; filename: string; pageCount: number }> {
    if (!(await this.isInstalled(workspaceId))) {
      throw new ForbiddenException('插件未安装：知识库 DOCX 导出');
    }
    const space = await this.prisma.kbSpace.findFirst({
      where: { id: spaceId, workspaceId, deletedAt: null },
      select: { id: true, name: true, description: true },
    });
    if (!space) throw new NotFoundException('知识库空间不存在');

    const rows = await this.prisma.kbPage.findMany({
      where: {
        workspaceId,
        spaceId: space.id,
        deletedAt: null,
        // 2026-12-05 审计 P1：批量导出会带出 contentText，PRIVATE 页面必须按角色过滤，
        // 否则 VIEWER 一次就能导出整空间的私密文档（比单页 export 泄露面更大）。
        OR: [{ visibility: { not: 'PRIVATE' } }, { allowedRoleIds: { has: role ?? '' } }],
      },
      select: {
        id: true,
        parentId: true,
        title: true,
        status: true,
        sortOrder: true,
        contentText: true,
        updatedAt: true,
        author: { select: { name: true, email: true } },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      take: MAX_PAGES,
    });

    const ordered = this.orderPages(
      rows.map((r) => ({
        id: r.id,
        parentId: r.parentId,
        title: r.title,
        status: r.status,
        sortOrder: r.sortOrder,
        contentText: r.contentText ? r.contentText.slice(0, MAX_CHARS_PER_PAGE) : null,
        updatedAt: r.updatedAt,
        authorName: r.author?.name || r.author?.email || null,
      })),
    );

    const manuscript = await executePluginFunction<Manuscript>(kbDocxExportPlugin.code, 'buildManuscript', {
      space: { name: space.name, description: space.description },
      pages: ordered,
      options,
      generatedAt: new Date().toISOString(),
    });
    if (!manuscript) throw new NotFoundException('插件未返回内容');

    const buffer = buildDocx(manuscript.blocks ?? []);
    const safe = space.name.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'kb';
    const stamp = new Date().toISOString().slice(0, 10);
    return { buffer, filename: `${safe}-${stamp}.docx`, pageCount: manuscript.pageCount ?? ordered.length };
  }
}
