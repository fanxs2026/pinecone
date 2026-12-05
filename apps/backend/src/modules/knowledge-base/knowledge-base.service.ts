import { Injectable, NotFoundException, ForbiddenException, ConflictException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateSpaceDto } from './dto/create-space.dto';
import { UpdateSpaceDto } from './dto/update-space.dto';
import { CreatePageDto } from './dto/create-page.dto';
import { UpdatePageDto } from './dto/update-page.dto';
import { CreateCommentDto } from './dto/create-comment.dto';
import { LinkEntityDto, CreatePageFromEntityDto } from './dto/kb-link.dto';
import { Prisma } from '../../generated/client';
import type { PaginatedResult } from '../../common/dto/pagination.dto';
import { slugify } from '../../common/utils/slugify';

const userSelect = { select: { id: true, email: true, name: true } };

// SECURITY/STORAGE: page content is a Tiptap JSON stored as a DB row; inline
// base64 images inflate it quickly. Reject oversized payloads at the API edge.
// 2026-12-01：512KB → 8MB（老板拍板）。512KB 时含多张内嵌图的文档根本存不下，
// 前端只表现为"保存不了"且无提示。Express body 上限保持 10MB（main.ts），
// 8MB 内容 + JSON 包装仍在 10MB 以内，无需再调。
const PAGE_CONTENT_MAX_BYTES = 8 * 1024 * 1024; // 8MB serialized JSON
const PAGE_CONTENT_MAX_MB = PAGE_CONTENT_MAX_BYTES / (1024 * 1024);

// G1 知识库 P2-A 版本快照保留策略（2026-12-01）：每页只留最近 5 个版本。
// 内容放宽到 8MB 后，无节制快照会让 kb_page_versions 迅速膨胀（8MB × 版本数），
// 因此每次写快照后就地裁掉更早的版本——保留回滚能力，同时给存储兜底。
const KB_PAGE_VERSIONS_KEPT = 5;

// 全文检索向量只吃正文前段：PG tsvector 有 1MB 单值硬上限（见 syncSearchVector）
const KB_SEARCH_TEXT_MAX_CHARS = 200_000;

// 2026-12-05 审计 P2-3：分页 take 必须钳制。
// 不钳制时 `?take=1000000` 单请求就能把整表读进内存（10MB body 上限与 100 req/min 限流都拦不住）。
const KB_TAKE_MAX = 200; // 常规列表
const KB_TAKE_MAX_TREE = 2000; // 整空间页面树（侧栏/导出用，允许更大但仍有界）

/** 分页参数归一：非法/缺失回落默认值，超限截到 max */
function clampTake(take: number, def: number, max: number): number {
  const n = Number.isFinite(take) ? Math.trunc(take) : def;
  if (!n || n < 1) return def;
  return Math.min(n, max);
}


// 纯文本正文上限（2026-12-01 审计）：contentText 走 TEXT 列无长度约束，
// 若不校验就能用"小 content + 巨 contentText"绕过 8MB 内容上限刷存储。
// 正常文档的纯文本远小于此值（8MB Tiptap JSON 通常只对应几百 KB 文本）。
const PAGE_TEXT_MAX_BYTES = 2 * 1024 * 1024; // 2MB

function assertPageTextSize(contentText: unknown) {
  if (typeof contentText !== 'string') return;
  const size = Buffer.byteLength(contentText, 'utf8');
  if (size > PAGE_TEXT_MAX_BYTES) {
    throw new BadRequestException(
      `Page plain text is ${(size / (1024 * 1024)).toFixed(2)}MB, which exceeds the ${
        PAGE_TEXT_MAX_BYTES / (1024 * 1024)
      }MB limit`,
    );
  }
}

function assertPageContentSize(content: unknown) {
  if (content === undefined || content === null) return;
  const size = Buffer.byteLength(JSON.stringify(content), 'utf8');
  if (size > PAGE_CONTENT_MAX_BYTES) {
    const actualMb = (size / (1024 * 1024)).toFixed(2);
    throw new BadRequestException(
      `Page content is ${actualMb}MB, which exceeds the ${PAGE_CONTENT_MAX_MB}MB limit. ` +
        `Inline images bloat the document — reduce image count/size or upload them as attachments.`,
    );
  }
}

@Injectable()
export class KnowledgeBaseService {
  constructor(private prisma: PrismaService) {}

  // ============================================================
  // Spaces
  // ============================================================

  async listSpaces(workspaceId: string, skip = 0, take = 50): Promise<PaginatedResult<any>> {
    take = clampTake(take, 50, KB_TAKE_MAX);
    const [items, total] = await this.prisma.$transaction([
      this.prisma.kbSpace.findMany({
        where: { workspaceId, deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        include: { _count: { select: { pages: true } } },
        skip,
        take,
      }),
      this.prisma.kbSpace.count({ where: { workspaceId, deletedAt: null } }),
    ]);
    return { items, total, skip, take };
  }

  async getSpace(workspaceId: string, id: string) {
    const space = await this.prisma.kbSpace.findFirst({
      where: { id, workspaceId, deletedAt: null },
    });
    if (!space) throw new NotFoundException('Space not found');
    return space;
  }

  // KbSpace 表没有 createdById 列（见 schema），userId 目前只作为调用契约保留
  async createSpace(workspaceId: string, dto: CreateSpaceDto, _userId: string) {
    const slug = dto.slug || slugify(dto.name);

    try {
      return await this.prisma.kbSpace.create({
        data: { workspaceId, name: dto.name, slug, icon: dto.icon, description: dto.description },
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException(`Space slug "${slug}" already exists`);
      }
      throw err;
    }
  }

  async updateSpace(workspaceId: string, id: string, dto: UpdateSpaceDto) {
    const space = await this.getSpace(workspaceId, id);
    const updateData: any = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.icon !== undefined) updateData.icon = dto.icon;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.visibility !== undefined) updateData.visibility = dto.visibility;
    return this.prisma.kbSpace.update({
      where: { id: space.id },
      data: updateData,
    });
  }

  async deleteSpace(workspaceId: string, id: string) {
    const space = await this.getSpace(workspaceId, id);
    return this.prisma.kbSpace.update({
      where: { id: space.id },
      data: { deletedAt: new Date() },
    });
  }

  // ============================================================
  // Pages
  // ============================================================

  // F-01(复测) 修复：tx 可选参数——事务内调用时用事务客户端，保证读一致
  private async buildPath(
    workspaceId: string,
    parentId?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    if (!parentId) return '/';
    const client = tx ?? this.prisma;
    const parent = await client.kbPage.findFirst({
      where: { id: parentId, workspaceId, deletedAt: null },
      select: { path: true, id: true },
    });
    if (!parent) throw new NotFoundException('Parent page not found');
    return `${parent.path || '/'}${parent.id}/`;
  }

  /**
   * 防循环引用校验：新父级不能是页面自身或其子孙（否则父子互指导致页面树损坏）。
   * - parentId 为空（移到根级）天然安全，直接返回
   * - 从该页出发沿 parentId 链向上走，若到达 parentId 说明父级是自身后代 → 400
   */
  private async assertSafeParent(
    workspaceId: string,
    pageId: string,
    parentId?: string | null,
    tx?: Prisma.TransactionClient,
  ) {
    if (!parentId) return;
    if (parentId === pageId) {
      throw new BadRequestException('Cannot move a page under itself');
    }
    const client = tx ?? this.prisma;
    // 沿父链向上追溯：收集所有祖先，若出现 parentId 则构成循环
    const ancestors = new Set<string>();
    let current: string | null = parentId;
    while (current) {
      if (current === pageId) {
        throw new BadRequestException('Cannot move a page under its own descendant');
      }
      if (ancestors.has(current)) break; // 已有环（防御）
      ancestors.add(current);
      const row: { parentId: string | null } | null = await client.kbPage.findFirst({
        where: { id: current, workspaceId, deletedAt: null },
        select: { parentId: true },
      });
      if (!row) break; // 父级不存在/悬空，由 buildPath 抛 NotFound
      current = row.parentId;
    }
  }

  async listPages(workspaceId: string, spaceId?: string, parentId?: string, skip = 0, take = 50, role?: string): Promise<PaginatedResult<any>> {
    take = clampTake(take, 50, KB_TAKE_MAX);
    const where: Prisma.KbPageWhereInput = {
      workspaceId,
      deletedAt: null,
    };
    if (spaceId !== undefined) where.spaceId = spaceId || null;
    if (parentId !== undefined) where.parentId = parentId || null;
    // G1 知识库 P1-B：PRIVATE 页面仅白名单角色可见（列表过滤）
    if (role) {
      where.OR = [
        { visibility: { not: 'PRIVATE' } },
        { allowedRoleIds: { has: role } },
      ];
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.kbPage.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }],
        include: {
          author: userSelect,
          updater: userSelect,
          tags: { include: { tag: true } },
          _count: { select: { children: true, comments: true } },
        },
        skip,
        take,
      }),
      this.prisma.kbPage.count({ where }),
    ]);
    return { items, total, skip, take };
  }

  async listAllPagesInSpace(workspaceId: string, spaceId: string, skip = 0, take = 500, role?: string) {
    take = clampTake(take, 500, KB_TAKE_MAX_TREE);
    return this.prisma.kbPage.findMany({
      where: {
        workspaceId, spaceId, deletedAt: null,
        ...(role
          ? { OR: [{ visibility: { not: 'PRIVATE' } }, { allowedRoleIds: { has: role } }] }
          : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { title: 'asc' }],
      skip,
      take,
      select: {
        id: true, title: true, slug: true, parentId: true, path: true,
        sortOrder: true, status: true, spaceId: true,
        _count: { select: { children: true } },
      },
    });
  }

  async getPage(workspaceId: string, id: string, role?: string) {
    const page = await this.prisma.kbPage.findFirst({
      where: { id, workspaceId, deletedAt: null },
      include: {
        space: true,
        author: userSelect,
        updater: userSelect,
        tags: { include: { tag: true } },
        _count: { select: { children: true, comments: true } },
      },
    });
    if (!page) throw new NotFoundException('Page not found');
    // G1 知识库 P1-B：PRIVATE 页面按角色白名单过滤（controller 传入当前用户角色）
    this.assertPageVisible(page, role);
    return page;
  }

  /** G1 知识库 P1-B：PRIVATE 页面仅 allowedRoleIds 命中角色可见 */
  private assertPageVisible(page: { visibility?: string | null; allowedRoleIds?: string[] }, role?: string) {
    // 2026-12-05 审计 P1 修复：改为 fail-closed。
    // 原实现 `if (!role) return;` 意味着「调用方忘传 role」= 放行，导致 export / versions /
    // comments / links 等子资源端点成了 PRIVATE 页面的读取旁路（entity-pages 还能泄漏 id）。
    // 现在：非 PRIVATE 直接放行；PRIVATE 必须有命中白名单的 role，未传 role 一律 404。
    if (page.visibility !== 'PRIVATE') return;
    const allowed = page.allowedRoleIds ?? [];
    if (!role || !allowed.includes(role)) {
      throw new NotFoundException('Page not found');
    }
  }

  /**
   * 2026-12-05 审计 P1：列表 / 反查类查询的 PRIVATE 过滤片段。
   * role 未传时同样 fail-closed（`has: ''` 命不中任何真实角色）。
   */
  private visibleClause(role?: string): Prisma.KbPageWhereInput {
    return {
      OR: [{ visibility: { not: 'PRIVATE' } }, { allowedRoleIds: { has: role ?? '' } }],
    };
  }

  /** searchVector 维护（P2-B）：写入时同步 tsvector，用 simple 分词（中英文按标点/空白切分，中文整串可搜） */
  /**
   * 同步全文检索向量。
   *
   * 2026-12-01：内容上限放宽到 8MB 后必须截断——PostgreSQL 的 tsvector 单值硬上限
   * 是 1MB，直接对超大正文做 to_tsvector 会抛 "string is too long for tsvector"，
   * 表现是保存直接 500（比原来 400 更糟）。检索只需要正文前段，截断无实际损失。
   */
  private async syncSearchVector(tx: Prisma.TransactionClient, pageId: string, contentText: string | null | undefined) {
    const text = (contentText ?? '').slice(0, KB_SEARCH_TEXT_MAX_CHARS);
    await tx.$executeRaw`UPDATE "kb_pages" SET "searchVector" = to_tsvector('simple', ${text}) WHERE "id" = ${pageId}`;
  }

  async createPage(workspaceId: string, dto: CreatePageDto, userId: string) {
    const slug = dto.slug || slugify(dto.title);
    const path = await this.buildPath(workspaceId, dto.parentId);
    assertPageContentSize(dto.content);
    assertPageTextSize(dto.contentText);

    // SECURITY: space must belong to the current workspace
    if (dto.spaceId) {
      const space = await this.prisma.kbSpace.findFirst({
        where: { id: dto.spaceId, workspaceId },
        select: { id: true },
      });
      if (!space) throw new NotFoundException('Space not found');
    }

    // 2026-12-01 审计修复：@@unique([workspaceId, spaceId, slug]) 不区分软删，
    // 删掉的页面仍占着 slug → 用户重建同名文档得到 409「slug 已存在」，
    // 而界面上根本看不到同名文档（幽灵冲突）。建页前先让软删行让位（改归档后缀）。
    const archivedHolder = await this.prisma.kbPage.findFirst({
      where: { workspaceId, spaceId: dto.spaceId || null, slug, deletedAt: { not: null } },
      select: { id: true },
    });
    if (archivedHolder) {
      await this.prisma.kbPage.update({
        where: { id: archivedHolder.id },
        data: { slug: `${slug}--deleted-${Date.now().toString(36)}` },
      });
    }

    try {
      const created = await this.prisma.kbPage.create({
        data: {
          workspaceId,
          spaceId: dto.spaceId || null,
          parentId: dto.parentId || null,
          path,
          title: dto.title,
          slug,
          content: dto.content || undefined,
          contentText: dto.contentText || undefined,
          status: dto.status || 'draft',
          visibility: dto.visibility || 'SPACE',
          allowedRoleIds: dto.allowedRoleIds ?? [],
          authorId: userId,
        },
        include: { author: userSelect, tags: { include: { tag: true } } },
      });
      // P2-B：创建后同步 searchVector
      await this.syncSearchVector(this.prisma, created.id, created.contentText);
      return created;
    } catch (err: any) {
      if (err?.code === 'P2002') {
        throw new ConflictException(`Page slug "${slug}" already exists in this space`);
      }
      throw err;
    }
  }

  async updatePage(workspaceId: string, id: string, dto: UpdatePageDto, userId: string, role?: string) {
    // 2026-12-05 审计 P1：role 必须传给 getPage，否则 PRIVATE 页面可被任意成员改写
    const page = await this.getPage(workspaceId, id, role);

    const data: Prisma.KbPageUncheckedUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.slug !== undefined) data.slug = dto.slug;
    if (dto.content !== undefined) {
      assertPageContentSize(dto.content);
      data.content = dto.content;
    }
    if (dto.contentText !== undefined) {
      assertPageTextSize(dto.contentText);
      data.contentText = dto.contentText;
    }
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.visibility !== undefined) data.visibility = dto.visibility;
    if (dto.allowedRoleIds !== undefined) data.allowedRoleIds = dto.allowedRoleIds;
    data.updaterId = userId;
    // 2026-12-01 审计修复：版本号改为原子自增。
    // 原写法 `page.version + 1` 基于事务外读到的旧值，两人同时保存会写入同一个版本号
    // （后者撞 kb_page_versions 的 (pageId, version) 唯一约束 → 500/409，等于丢一次保存）。
    data.version = { increment: 1 };

    // G1 知识库 P2-A：内容变化时快照旧版本（diff 预览 + 回滚数据源）
    const snapshotVersion = page.version;

    // Handle space change（P2-13：跨 space 时新父级必须属于新 space）
    if (dto.spaceId !== undefined && dto.spaceId !== page.spaceId) {
      if (dto.spaceId && dto.spaceId !== page.spaceId) {
        await this.getSpace(workspaceId, dto.spaceId);
        if (dto.parentId) {
          const parent = await this.prisma.kbPage.findFirst({
            where: { id: dto.parentId, workspaceId, deletedAt: null },
            select: { spaceId: true },
          });
          if (!parent || parent.spaceId !== dto.spaceId) {
            throw new BadRequestException('Parent page must be in the same space');
          }
        }
      }
      data.spaceId = dto.spaceId;
    }

    // P2-12 修复：级联 path 更新 + 页面更新包进同一事务（原子，防半更新）
    try {
      return await this.prisma.$transaction(async (tx) => {
      if (dto.parentId !== undefined && dto.parentId !== page.parentId) {
        // 防循环引用：新父级不能是自身或其子孙（事务内用 tx 保证读一致）
        await this.assertSafeParent(workspaceId, page.id, dto.parentId, tx);
        const oldPath = page.path ? `${page.path}${page.id}/` : `/${page.id}/`;
        data.parentId = dto.parentId || null;
        data.path = await this.buildPath(workspaceId, dto.parentId, tx);

        // Cascade path update to all sub-pages via raw SQL (Prisma can't do string replace on fields)
        // 注：$executeRawUnsafe 但全部使用 $1..$N 参数绑定（无字符串拼接），无 SQL 注入风险
        const newPath = data.path;
        await tx.$executeRawUnsafe(
          `UPDATE "kb_pages" SET "path" = REPLACE("path", $1, $2) WHERE "workspaceId" = $3 AND "path" LIKE $4`,
          oldPath, newPath, workspaceId, `${oldPath}%`,
        );
      }

      const updated = await tx.kbPage.update({
        where: { id: page.id },
        data,
        include: { author: userSelect, updater: userSelect, tags: { include: { tag: true } } },
      });

      // P2-A：内容或标题变化 → 写版本快照（仅内容相关变更）
      if (dto.content !== undefined || dto.contentText !== undefined) {
        // 2026-12-01 审计修复：改走原生 INSERT ... ON CONFLICT DO NOTHING。
        // 并发保存同一页时两个事务都会尝试写同一个 snapshotVersion，用 Prisma create
        // 会抛 P2002 并让整个 PG 事务进入 aborted 状态（后续 searchVector 同步全挂）。
        // 冲突语义本来就是「这一版已经有人存过快照」，跳过即可，不该让保存失败。
        const snapshotJson =
          page.content === null || page.content === undefined ? null : JSON.stringify(page.content);
        await tx.$executeRaw`
          INSERT INTO "kb_page_versions" ("id", "pageId", "version", "contentSnapshot", "editorId", "createdAt")
          VALUES (gen_random_uuid(), ${page.id}::uuid, ${snapshotVersion}, ${snapshotJson}::jsonb, ${userId}::uuid, now())
          ON CONFLICT ("pageId", "version") DO NOTHING
        `;
        // 保留最近 KB_PAGE_VERSIONS_KEPT 个快照（8MB 内容下必须兜底，否则版本表爆炸）
        const stale = await tx.kbPageVersion.findMany({
          where: { pageId: page.id },
          orderBy: { version: 'desc' },
          select: { id: true },
          skip: KB_PAGE_VERSIONS_KEPT,
        });
        if (stale.length > 0) {
          await tx.kbPageVersion.deleteMany({ where: { id: { in: stale.map((v) => v.id) } } });
        }
      }
      // P2-B：同步 searchVector（事务内）
      if (dto.contentText !== undefined) {
        await this.syncSearchVector(tx, page.id, dto.contentText);
      }
      return updated;
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        // 2026-12-01 审计修复：P2002 可能来自 slug 唯一约束，也可能来自其他唯一约束，
        // 一律报「slug 已存在」会误导（并发保存曾被错报成 slug 冲突）。
        const target = Array.isArray(err?.meta?.target)
          ? err.meta.target.join(',')
          : String(err?.meta?.target ?? '');
        if (target.includes('slug')) {
          throw new ConflictException(`Page slug "${dto.slug}" already exists in this space`);
        }
        throw new ConflictException('Update conflict, please retry');
      }
      throw err;
    }
  }

  async deletePage(workspaceId: string, id: string, role?: string) {
    // 2026-12-05 审计 P1：同上，role 下传而非用 'ADMIN' 兜底（兜底等于内部调用越权）
    const page = await this.getPage(workspaceId, id, role);
    const currentPath = page.path ? `${page.path}${page.id}/` : `/${page.id}/`;
    // Soft-delete page and all children
    await this.prisma.kbPage.updateMany({
      where: {
        workspaceId,
        deletedAt: null,
        OR: [
          { id: page.id },
          { path: { startsWith: currentPath } },
        ],
      },
      data: { deletedAt: new Date() },
    });
    return { deleted: true };
  }

  // ============================================================
  // Comments
  // ============================================================

  async listComments(workspaceId: string, pageId: string, skip = 0, take = 50, role?: string): Promise<PaginatedResult<any>> {
    take = clampTake(take, 50, KB_TAKE_MAX);
    // 2026-12-05 审计 P1：评论属于页面内容，PRIVATE 页面评论必须与正文同权限
    await this.getPage(workspaceId, pageId, role);
    const where = { workspaceId, pageId, deletedAt: null };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.kbComment.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        include: { author: userSelect },
        skip,
        take,
      }),
      this.prisma.kbComment.count({ where }),
    ]);
    return { items, total, skip, take };
  }

  async createComment(workspaceId: string, dto: CreateCommentDto, userId: string, role?: string) {
    // Validate page exists（2026-12-05 审计 P1：同时校验 PRIVATE 可见性）
    await this.getPage(workspaceId, dto.pageId, role);

    if (dto.parentId) {
      const parent = await this.prisma.kbComment.findFirst({
        where: { id: dto.parentId, workspaceId, deletedAt: null },
      });
      if (!parent) throw new NotFoundException('Parent comment not found');
    }

    return this.prisma.kbComment.create({
      data: {
        workspaceId,
        pageId: dto.pageId,
        parentId: dto.parentId || null,
        authorId: userId,
        body: dto.body,
      },
      include: { author: userSelect },
    });
  }

  async deleteComment(workspaceId: string, id: string, userId: string) {
    const comment = await this.prisma.kbComment.findFirst({
      where: { id, workspaceId, deletedAt: null },
    });
    if (!comment) throw new NotFoundException('Comment not found');
    if (comment.authorId !== userId) throw new ForbiddenException('Cannot delete another user\'s comment');

    return this.prisma.kbComment.update({
      where: { id: comment.id },
      data: { deletedAt: new Date() },
    });
  }

  // ============================================================
  // Tags
  // ============================================================

  async listTags(workspaceId: string) {
    const tags = await this.prisma.kbTag.findMany({
      where: { workspaceId },
    });

    // Count only pages that are NOT soft-deleted
    const counts = await this.prisma.$queryRawUnsafe<{ tagId: string; count: bigint }[]>(
      `SELECT kpt."tagId" as "tagId", COUNT(*) as count
       FROM "kb_page_tags" kpt
       JOIN "kb_pages" p ON p.id = kpt."pageId" AND p."deletedAt" IS NULL
       WHERE kpt."tagId" = ANY($1)
       GROUP BY kpt."tagId"`,
      tags.map((t) => t.id),
    );

    const countMap = new Map<string, number>();
    for (const row of counts) {
      countMap.set(row.tagId, Number(row.count));
    }

    return tags.map((tag) => ({
      ...tag,
      _count: { pages: countMap.get(tag.id) || 0 },
    }));
  }

  async upsertTag(workspaceId: string, name: string, color?: string) {
    const slug = slugify(name);
    return this.prisma.kbTag.upsert({
      where: { workspaceId_slug: { workspaceId, slug } },
      create: { workspaceId, name, slug, color },
      update: { name, color },
    });
  }

  async addTagToPage(workspaceId: string, pageId: string, tagId: string, role?: string) {
    await this.getPage(workspaceId, pageId, role);
    // SECURITY: tag must belong to the current workspace
    const tag = await this.prisma.kbTag.findFirst({
      where: { id: tagId, workspaceId },
      select: { id: true },
    });
    if (!tag) throw new NotFoundException('Tag not found');
    return this.prisma.kbPageTag.upsert({
      where: { pageId_tagId: { pageId, tagId } },
      create: { pageId, tagId },
      update: {},
    });
  }

  async removeTagFromPage(workspaceId: string, pageId: string, tagId: string, role?: string) {
    await this.getPage(workspaceId, pageId, role);
    await this.prisma.kbPageTag.deleteMany({ where: { pageId, tagId } });
  }

  // ============================================================
  // Templates
  // ============================================================

  async getTemplates(workspaceId: string, role?: string) {
    return this.prisma.kbPage.findMany({
      where: {
        workspaceId,
        status: 'template',
        deletedAt: null,
        // 2026-12-05 审计 P1：模板列表也返回 content，PRIVATE 模板不得外泄
        ...this.visibleClause(role),
      },
      include: { tags: { include: { tag: true } } },
    });
  }

  async createFromTemplate(workspaceId: string, templateId: string, dto: CreatePageDto, userId: string, role?: string) {
    const template = await this.getPage(workspaceId, templateId, role);
    return this.createPage(workspaceId, {
      ...dto,
      content: template.content,
      contentText: template.contentText ?? undefined,
    }, userId);
  }

  // ============================================================
  // Search
  // ============================================================

  // G1 知识库 P2-B：全文检索走 searchVector 列（GIN 索引）+ 标题前缀兜底；PRIVATE 页面按角色白名单过滤
  async search(workspaceId: string, query: string, role?: string) {
    if (!query.trim()) return [];
    const q = `%${query}%`;
    // K 修复（2026-08-19）：$queryRawUnsafe → Prisma.sql 参数化；roleClause 动态拼接，占位符与实际参数一致
    const roleClause = role
      ? Prisma.sql`AND ("visibility" <> 'PRIVATE' OR "allowedRoleIds" @> ARRAY[${role}]::text[])`
      : Prisma.sql`AND "visibility" <> 'PRIVATE'`;
    return this.prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT id, title, slug, "spaceId", "parentId", status, "contentText",
             ts_rank("searchVector", plainto_tsquery('simple', ${query})) as rank
      FROM "kb_pages"
      WHERE "workspaceId" = ${workspaceId} AND "deletedAt" IS NULL
        AND ("searchVector" @@ plainto_tsquery('simple', ${query}) OR title ILIKE ${q})
        ${roleClause}
      ORDER BY
        CASE WHEN title ILIKE ${`${query}%`} THEN 0 ELSE 1 END,
        rank DESC,
        "updatedAt" DESC
      LIMIT 20
    `);
  }

  // ============================================================
  // Move / Reorder
  // ============================================================

  async movePage(workspaceId: string, id: string, dto: { parentId?: string | null; sortOrder?: number }, role?: string) {
    const page = await this.getPage(workspaceId, id, role);
    const data: any = {};
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;

    // P2-12/13 修复：级联 path + 页面更新原子事务；新父级必须与页面同 space
    return this.prisma.$transaction(async (tx) => {
      if (dto.parentId !== undefined && dto.parentId !== page.parentId) {
        // 防循环引用：新父级不能是自身或其子孙（事务内用 tx 保证读一致）
        await this.assertSafeParent(workspaceId, page.id, dto.parentId, tx);
        // P2-13：新父级必须与页面同 space（防止跨 space 移动产生悬空父级）
        if (dto.parentId) {
          const parent = await tx.kbPage.findFirst({
            where: { id: dto.parentId, workspaceId, deletedAt: null },
            select: { spaceId: true },
          });
          if (!parent || parent.spaceId !== page.spaceId) {
            throw new BadRequestException('Parent page must be in the same space');
          }
        }
        // Same cascade logic as updatePage: rebuild this page's path and
        // propagate the change to all descendants, otherwise stale paths break
        // cascading soft-deletes and the path chain.
        const oldPath = page.path ? `${page.path}${page.id}/` : `/${page.id}/`;
        data.parentId = dto.parentId;
        data.path = await this.buildPath(workspaceId, dto.parentId || undefined, tx);
        // 注：$executeRawUnsafe 但全部参数绑定（$1..$N），无注入风险
        await tx.$executeRawUnsafe(
          `UPDATE "kb_pages" SET "path" = REPLACE("path", $1, $2) WHERE "workspaceId" = $3 AND "path" LIKE $4`,
          oldPath, data.path, workspaceId, `${oldPath}%`,
        );
      }
      return tx.kbPage.update({
        where: { id: page.id },
        data,
        select: { id: true, title: true, slug: true, parentId: true, path: true, sortOrder: true },
      });
    });
  }

  // ============================================================
  // Export
  // ============================================================

  async exportPage(workspaceId: string, id: string, format: string, role?: string) {
    // 2026-12-05 审计 P1：导出让 PRIVATE 正文可被任意 VIEWER 读取，必须校验 role
    const page = await this.getPage(workspaceId, id, role);
    if (format === 'markdown') {
      const lines: string[] = [];
      lines.push(`# ${page.title}`);
      lines.push('');
      lines.push(`> 版本 ${page.version} · ${new Date(page.updatedAt).toLocaleDateString('zh-CN')}`);
      lines.push('');
      if (page.contentText) {
        lines.push(page.contentText);
      }
      return { filename: `${page.slug || page.id}.md`, content: lines.join('\n') };
    }
    if (format === 'text') {
      return { filename: `${page.slug || page.id}.txt`, content: `# ${page.title}\n\n${page.contentText || ''}` };
    }
    return page;
  }

  // ============================================================
  // G1 知识库 P1-A：KbPage ↔ 研发工作项双向关联
  // ============================================================

  /** 实体类型 → Prisma 模型映射（标题解析用） */
  private readonly ENTITY_MODEL: Record<string, string> = {
    IDEA: 'idea',
    FEATURE: 'feature',
    STORY: 'story',
    SUPPORT: 'support',
    RELEASE: 'release',
    TEST_CASE: 'testCase',
  };

  private async entityTitle(entityType: string, entityId: string): Promise<string | null> {
    const model = this.ENTITY_MODEL[entityType];
    if (!model) return null;
    // 不 select 固定字段：不同实体字段集不同（Story 无 name，Release 无 title），全字段返回再取
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row: { title?: string; name?: string; code?: string } | null = await (this.prisma as any)[model]
      .findUnique({ where: { id: entityId } })
      .catch(() => null);
    if (!row) return null;
    return row.title || row.name || row.code || null;
  }

  /** 页面关联列表（含实体标题，供卡片展示） */
  async listPageLinks(workspaceId: string, pageId: string, role?: string) {
    const page = await this.getPage(workspaceId, pageId, role);
    const links = await this.prisma.kbPageLink.findMany({
      where: { workspaceId, pageId: page.id },
      orderBy: { createdAt: 'asc' },
    });
    const resolved = await Promise.all(
      links.map(async (l) => ({ ...l, entityTitle: await this.entityTitle(l.entityType, l.entityId) })),
    );
    return resolved;
  }

  /** 添加关联（页面 ← 实体） */
  async linkEntityToPage(workspaceId: string, pageId: string, dto: LinkEntityDto, userId: string, role?: string) {
    const page = await this.getPage(workspaceId, pageId, role);
    // SECURITY: 关联的实体必须属于当前工作区
    const model = this.ENTITY_MODEL[dto.entityType];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entity = await (this.prisma as any)[model]
      .findFirst({ where: { id: dto.entityId, workspaceId }, select: { id: true } })
      .catch(() => null);
    if (!entity) throw new NotFoundException('Entity not found in this workspace');
    return this.prisma.kbPageLink.create({
      data: {
        workspaceId,
        pageId: page.id,
        entityType: dto.entityType,
        entityId: dto.entityId,
        linkType: dto.linkType ?? 'REFERENCE',
        createdById: userId,
      },
    });
  }

  /** 移除关联 */
  async removePageLink(workspaceId: string, pageId: string, linkId: string) {
    const link = await this.prisma.kbPageLink.findFirst({ where: { id: linkId, workspaceId, pageId } });
    if (!link) throw new NotFoundException('Link not found');
    await this.prisma.kbPageLink.delete({ where: { id: linkId } });
    return { ok: true };
  }

  /** 反向查询：实体详情页的「相关知识」（KbPageLink where entityId） */
  async listEntityPages(workspaceId: string, entityType: string, entityId: string, role?: string) {
    return this.prisma.kbPageLink.findMany({
      where: {
        workspaceId,
        entityType,
        entityId,
        // 2026-12-05 审计 P1：这里是单页 export / versions 的 pageId 来源，
        // 不过滤 PRIVATE 就等于把 PRIVATE 页面的 id 直接发给任意 VIEWER。
        page: { deletedAt: null, ...this.visibleClause(role) },
      },
      orderBy: { createdAt: 'desc' },
      include: { page: { select: { id: true, title: true, slug: true, status: true, spaceId: true, updatedAt: true } } },
    });
  }

  /** 实体搜索（关联选择器用）：按各实体实际存在的标题/编码字段模糊匹配 */
  async searchEntities(workspaceId: string, entityType: string, q?: string) {
    const model = this.ENTITY_MODEL[entityType];
    if (!model) throw new BadRequestException('Unsupported entity type: ' + entityType);
    // 各实体字段集不同（Release 无 title，Story/Support 无 name）——只 OR 确定存在的字段，避免 Prisma 运行时字段校验报错
    const searchFields = this.ENTITY_SEARCH_FIELDS[entityType] ?? ['title', 'code'];
    const kw = q?.trim();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { workspaceId, deletedAt: null };
    if (kw) {
      where.OR = searchFields.map((f) => ({ [f]: { contains: kw, mode: 'insensitive' } }));
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = await (this.prisma as any)[model]
      .findMany({ where, take: 10, orderBy: { createdAt: 'desc' } })
      .catch(() => []);
    return rows.map((r: any) => ({
      id: r.id,
      title: r.title || r.name || r.code || '',
      code: r.code ?? null,
      status: r.status ?? null,
    }));
  }

  /** 实体标题字段映射（搜索白名单，防不存在字段） */
  private readonly ENTITY_SEARCH_FIELDS: Record<string, string[]> = {
    IDEA: ['title'],
    FEATURE: ['title'],
    STORY: ['title', 'code'],
    SUPPORT: ['title', 'code'],
    RELEASE: ['name', 'code'],
    TEST_CASE: ['title', 'code'],
  };

  /** 从研发工作项一键沉淀知识库页面（标题=实体标题，正文=实体信息，linkType=GENERATED_FROM） */
  async createPageFromEntity(workspaceId: string, dto: CreatePageFromEntityDto, userId: string) {
    const model = this.ENTITY_MODEL[dto.entityType];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entity = await (this.prisma as any)[model]
      .findFirst({
        where: { id: dto.entityId, workspaceId, deletedAt: null },
      })
      .catch(() => null);
    if (!entity) throw new NotFoundException('Entity not found');
    const title = (entity.title || entity.name || entity.code || '未命名') + '（' + dto.entityType + '）';
    const desc = entity.description ? String(entity.description).slice(0, 500) : '（由研发工作项自动沉淀，无描述）';
    const meta = '实体: ' + dto.entityType + ' · ' + (entity.code ?? '-') + ' · 状态: ' + (entity.status ?? '-') + ' · 负责人: ' + (entity.assigneeName ?? '-');
    // Tiptap JSON：元信息 + 描述
    const content = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: meta }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: desc }] },
      ],
    };
    const page = await this.createPage(
      workspaceId,
      { title, content, contentText: title + '\n' + meta + '\n' + desc, spaceId: dto.spaceId },
      userId,
    );
    // 沉淀页自动关联回实体（GENERATED_FROM）
    await this.prisma.kbPageLink
      .create({
        data: {
          workspaceId,
          pageId: page.id,
          entityType: dto.entityType,
          entityId: dto.entityId,
          linkType: 'GENERATED_FROM',
          createdById: userId,
        },
      })
      .catch(() => null); // 重复关联容忍
    return page;
  }

  // ============================================================
  // G1 知识库 P2-A：版本历史 / 回滚
  // ============================================================

  /** 版本列表（含编辑者） */
  async listPageVersions(workspaceId: string, pageId: string, role?: string) {
    const page = await this.getPage(workspaceId, pageId, role);
    return this.prisma.kbPageVersion.findMany({
      where: { pageId: page.id },
      orderBy: { version: 'desc' },
      include: { editor: { select: { id: true, email: true, name: true } } },
    });
  }

  /** 回滚到指定版本：写回 content，版本号+1，并留当前快照 */
  async rollbackPage(workspaceId: string, pageId: string, version: number, userId: string, role?: string) {
    const page = await this.getPage(workspaceId, pageId, role);
    const snap = await this.prisma.kbPageVersion.findFirst({ where: { pageId: page.id, version } });
    if (!snap) throw new NotFoundException('Version not found');
    return this.prisma.$transaction(async (tx) => {
      // 2026-12-01 审计修复：版本号原子自增 + 快照 ON CONFLICT DO NOTHING，
      // 理由同 updatePage（回滚与保存可能并发，撞 (pageId, version) 唯一约束会整单失败）
      const result = await tx.kbPage.update({
        where: { id: page.id },
        data: {
          content: (snap.contentSnapshot as object) ?? null,
          updaterId: userId,
          version: { increment: 1 },
        },
        include: { author: userSelect, updater: userSelect, tags: { include: { tag: true } } },
      });
      // 回滚前快照当前版本
      const snapshotJson =
        page.content === null || page.content === undefined ? null : JSON.stringify(page.content);
      await tx.$executeRaw`
        INSERT INTO "kb_page_versions" ("id", "pageId", "version", "contentSnapshot", "editorId", "createdAt")
        VALUES (gen_random_uuid(), ${page.id}::uuid, ${page.version}, ${snapshotJson}::jsonb, ${userId}::uuid, now())
        ON CONFLICT ("pageId", "version") DO NOTHING
      `;
      return result;
    });
  }
}
