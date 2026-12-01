import { Injectable, NotFoundException, BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ActivitiesService } from '../activities/activities.service';
import { EntityType, RelationType, ActionType } from '../../generated/enums';
import type { Prisma } from '../../generated/client';
import { withCodeRetry } from '../../common/code-generator';

@Injectable()
export class RelationsService {
  constructor(
    private prisma: PrismaService,
    private activitiesService: ActivitiesService,
  ) {}

  async promote(
    workspaceId: string,
    ideaId: string,
    userId: string,
    options?: { releaseId?: string; priority?: string },
  ) {
    const idea = await this.prisma.idea.findFirst({
      where: { id: ideaId, workspaceId },
    });
    if (!idea) throw new NotFoundException('Idea not found');

    const maxSort = await this.prisma.feature.aggregate({
      where: { workspaceId },
      _max: { sortOrder: true },
    });

    const feature = await withCodeRetry(this.prisma, workspaceId, 'FEATURE', (featureCode) =>
      this.prisma.feature.create({
        data: {
          workspaceId,
          code: featureCode,
          title: idea.title,
          description: idea.description,
          priority: options?.priority || 'P2',
          releaseId: options?.releaseId || null,
          assigneeId: idea.assigneeId,
          assigneeName: idea.assigneeName,
          createdById: userId,
          sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
        },
        include: {
          assignee: { select: { id: true, email: true, name: true } },
          release: { select: { id: true, name: true } },
        },
      }),
    );

    await this.prisma.entityRelation.create({
      data: {
        workspaceId,
        sourceEntityType: 'IDEA',
        sourceEntityId: ideaId,
        targetEntityType: 'FEATURE',
        targetEntityId: feature.id,
        relationType: 'PROMOTED_FROM',
      },
    });

    await this.activitiesService.log(
      EntityType.IDEA,
      ideaId,
      ActionType.UPDATED,
      userId,
      workspaceId,
      { action: 'PROMOTED_TO_FEATURE', featureId: feature.id } as unknown as Prisma.InputJsonValue,
    );

    await this.activitiesService.log(
      EntityType.FEATURE,
      feature.id,
      ActionType.CREATED,
      userId,
      workspaceId,
      { action: 'PROMOTED_FROM_IDEA', ideaId } as unknown as Prisma.InputJsonValue,
    );

    return feature;
  }

  async cloneFeature(workspaceId: string, featureId: string, userId: string) {
    const feature = await this.prisma.feature.findFirst({
      where: { id: featureId, workspaceId },
    });
    if (!feature) throw new NotFoundException('Feature not found');

    const maxSort = await this.prisma.story.aggregate({
      where: { workspaceId },
      _max: { sortOrder: true },
    });

    const story = await withCodeRetry(this.prisma, workspaceId, 'STORY', (code) =>
      this.prisma.story.create({
        data: {
          workspaceId,
          code,
          featureId: feature.id,
          title: feature.title,
          description: feature.description,
          priority: 'P2',
          status: 'TODO',
          createdById: userId,
          sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
        },
        include: {
          assignee: { select: { id: true, email: true, name: true } },
          feature: { select: { id: true, title: true } },
        },
      }),
    );

    await this.prisma.entityRelation.create({
      data: {
        workspaceId,
        sourceEntityType: 'FEATURE',
        sourceEntityId: featureId,
        targetEntityType: 'STORY',
        targetEntityId: story.id,
        relationType: 'CLONED_FROM',
      },
    });

    await this.activitiesService.log(
      EntityType.FEATURE,
      featureId,
      ActionType.UPDATED,
      userId,
      workspaceId,
      { action: 'CLONED_TO_STORY', storyId: story.id } as unknown as Prisma.InputJsonValue,
    );

    await this.activitiesService.log(
      EntityType.STORY,
      story.id,
      ActionType.CREATED,
      userId,
      workspaceId,
      { action: 'CLONED_FROM_FEATURE', featureId } as unknown as Prisma.InputJsonValue,
    );

    return story;
  }

  async cloneSupportTo(workspaceId: string, supportId: string, userId: string, targetType: 'IDEA' | 'FEATURE' | 'STORY', options?: { featureId?: string }) {
    const support = await this.prisma.support.findFirst({
      where: { id: supportId, workspaceId },
    });
    if (!support) throw new NotFoundException('Support not found');

    let created;
    if (targetType === 'IDEA') {
      created = await withCodeRetry(this.prisma, workspaceId, 'IDEA', (code) =>
        this.prisma.idea.create({
          data: {
            workspaceId,
            code,
            title: support.title,
            description: support.description,
            assigneeId: support.assigneeId,
            assigneeName: support.assigneeName,
            createdById: userId,
          },
          include: { createdBy: { select: { id: true, email: true, name: true } } },
        }),
      );
    } else if (targetType === 'FEATURE') {
      const maxSort = await this.prisma.feature.aggregate({ where: { workspaceId }, _max: { sortOrder: true } });
      created = await withCodeRetry(this.prisma, workspaceId, 'FEATURE', (code) =>
        this.prisma.feature.create({
          data: {
            workspaceId,
            code,
            title: support.title,
            description: support.description,
            assigneeId: support.assigneeId,
            assigneeName: support.assigneeName,
            createdById: userId,
            sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
          },
          include: { assignee: { select: { id: true, email: true, name: true } } },
        }),
      );
    } else {
      if (!options?.featureId) {
        throw new BadRequestException('featureId is required to clone support to story');
      }
      const featureId = options.featureId;
      const feature = await this.prisma.feature.findFirst({ where: { id: featureId, workspaceId } });
      if (!feature) throw new NotFoundException('Feature not found');
      const maxSort = await this.prisma.story.aggregate({ where: { workspaceId }, _max: { sortOrder: true } });
      created = await withCodeRetry(this.prisma, workspaceId, 'STORY', (code) =>
        this.prisma.story.create({
          data: {
            workspaceId,
            code,
            featureId,
            title: support.title,
            description: support.description,
            priority: 'P2',
            status: 'TODO',
            kind: support.type === 'DEFECT' ? 'DEFECT' : 'FEATURE', // 缺陷来源 → 缺陷任务
            createdById: userId,
            sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
          },
          include: { assignee: { select: { id: true, email: true, name: true } }, feature: { select: { id: true, title: true } } },
        }),
      );
    }

    await this.prisma.entityRelation.create({
      data: {
        workspaceId,
        sourceEntityType: 'SUPPORT',
        sourceEntityId: supportId,
        targetEntityType: targetType,
        targetEntityId: created.id,
        relationType: 'PROMOTED_FROM', // 原 CLONED_FROM → 提升语义统一（与 promote() Idea→Feature 一致）
      },
    });

    await this.activitiesService.log(
      EntityType.SUPPORT, supportId, ActionType.UPDATED, userId, workspaceId,
      { action: `CLONED_TO_${targetType}`, targetId: created.id } as unknown as Prisma.InputJsonValue,
    );

    return created;
  }

  // ============================================================
  // 手动关联（2026-12-01）：此前实体关联只能由升级/克隆产生，
  // RelationType.RELATED 从未被写入。这里开放人工建链：
  // 两个需求同一主题、或把新需求挂到已存在的功能上，都可手动关联。
  // 升级/克隆产生的 PROMOTED_FROM / CLONED_FROM 属追溯链，不允许删除。
  // ============================================================

  /** 手动关联允许的实体模型（与 KB 实体搜索保持一致，不含 TEST_CASE/IMPORT_JOB） */
  private readonly ENTITY_MODEL: Record<string, string> = {
    IDEA: 'idea',
    FEATURE: 'feature',
    STORY: 'story',
    SUPPORT: 'support',
  };

  /** 单实体手动关联条数上限：MEMBER 可无限建链，详情页会一次性拉全部关联 → 必须兜底 */
  private static readonly MAX_RELATED_PER_ENTITY = 50;

  private entityModel(entityType: string): string {
    const model = this.ENTITY_MODEL[entityType];
    if (!model) throw new BadRequestException(`Unsupported entity type: ${entityType}`);
    return model;
  }

  /**
   * 实体必须存在于当前工作区**且未被软删**。
   * 2026-12-01 审计修复：此前只校验 id+workspaceId，软删的实体仍可被关联，
   * 关联列表会出现点进去就 404 的幽灵条目。
   */
  private async assertEntityInWorkspace(workspaceId: string, entityType: string, entityId: string): Promise<void> {
    const model = this.entityModel(entityType);
    // 不加 .catch(() => null)：白名单 model + 确定字段，真出错要让 500 冒泡出来而不是伪装成 404
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = await (this.prisma as any)[model].findFirst({
      where: { id: entityId, workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!row) throw new NotFoundException(`${entityType} not found in this workspace`);
  }

  /** 关联对的无序锁键：A↔B 必须落到同一个 key 上 */
  private relationLockKey(workspaceId: string, a: string, b: string): string {
    return `relation:${workspaceId}:${[a, b].sort().join(':')}`;
  }

  async addRelated(
    workspaceId: string,
    dto: { sourceEntityType: string; sourceEntityId: string; targetEntityType: string; targetEntityId: string },
    userId: string,
  ) {
    const { sourceEntityType, sourceEntityId, targetEntityType, targetEntityId } = dto;

    if (sourceEntityType === targetEntityType && sourceEntityId === targetEntityId) {
      throw new BadRequestException('Cannot relate an entity to itself');
    }

    await Promise.all([
      this.assertEntityInWorkspace(workspaceId, sourceEntityType, sourceEntityId),
      this.assertEntityInWorkspace(workspaceId, targetEntityType, targetEntityId),
    ]);

    // 去重 + 建链放进同一事务，并用 advisory lock 串行化同一对实体：
    // entity_relations 没有唯一约束（PROMOTED_FROM 允许同对多条），"先查后写"存在
    // TOCTOU 竞态——两个用户同时点会落两条 RELATED，列表出现重复项。
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${this.relationLockKey(
        workspaceId,
        sourceEntityId,
        targetEntityId,
      )}))`;

      const existing = await tx.entityRelation.findFirst({
        where: {
          workspaceId,
          relationType: 'RELATED',
          OR: [
            { sourceEntityType: sourceEntityType as EntityType, sourceEntityId, targetEntityType: targetEntityType as EntityType, targetEntityId },
            { sourceEntityType: targetEntityType as EntityType, sourceEntityId: targetEntityId, targetEntityType: sourceEntityType as EntityType, targetEntityId: sourceEntityId },
          ],
        },
        select: { id: true },
      });
      if (existing) throw new ConflictException('These entities are already related');

      // 上限按「任一端命中」计：两端都不会超过 MAX_RELATED_PER_ENTITY
      const relatedCount = await tx.entityRelation.count({
        where: {
          workspaceId,
          relationType: 'RELATED',
          OR: [
            { sourceEntityId },
            { targetEntityId: sourceEntityId },
            { sourceEntityId: targetEntityId },
            { targetEntityId },
          ],
        },
      });
      if (relatedCount >= RelationsService.MAX_RELATED_PER_ENTITY) {
        throw new BadRequestException(
          `Entity already has ${RelationsService.MAX_RELATED_PER_ENTITY} manual relations (limit reached)`,
        );
      }

      return tx.entityRelation.create({
        data: {
          workspaceId,
          sourceEntityType: sourceEntityType as EntityType,
          sourceEntityId,
          targetEntityType: targetEntityType as EntityType,
          targetEntityId,
          relationType: 'RELATED',
        },
      });
    });

    // 双向各记一条活动，两边的详情页都能看到"谁关联了我"
    // 注：日志在事务外，写日志失败不会回滚关联（活动流非关键数据，可接受）
    await this.activitiesService.log(
      sourceEntityType as EntityType,
      sourceEntityId,
      ActionType.UPDATED,
      userId,
      workspaceId,
      { action: 'RELATION_ADDED', relationId: created.id, relatedEntityType: targetEntityType, relatedEntityId: targetEntityId } as unknown as Prisma.InputJsonValue,
    );
    await this.activitiesService.log(
      targetEntityType as EntityType,
      targetEntityId,
      ActionType.UPDATED,
      userId,
      workspaceId,
      { action: 'RELATION_ADDED', relationId: created.id, relatedEntityType: sourceEntityType, relatedEntityId: sourceEntityId } as unknown as Prisma.InputJsonValue,
    );

    return created;
  }

  async removeRelated(workspaceId: string, relationId: string, userId: string) {
    const rel = await this.prisma.entityRelation.findFirst({
      where: { id: relationId, workspaceId },
    });
    if (!rel) throw new NotFoundException('Relation not found');

    // Q4（老板拍板）：升级/克隆关系是追溯链，删了"这条需求升级成了哪个功能"就断了
    if (rel.relationType !== 'RELATED') {
      throw new ForbiddenException(
        'Promoted/cloned relations are part of the traceability chain and cannot be removed',
      );
    }

    await this.prisma.entityRelation.delete({ where: { id: relationId } });

    await this.activitiesService.log(
      rel.sourceEntityType,
      rel.sourceEntityId,
      ActionType.UPDATED,
      userId,
      workspaceId,
      { action: 'RELATION_REMOVED', relationId, relatedEntityType: rel.targetEntityType, relatedEntityId: rel.targetEntityId } as unknown as Prisma.InputJsonValue,
    );

    return { deleted: true };
  }

  /**
   * 关联选择器：按类型 + 关键词查工作区内实体。
   * entityType 传 'ALL' 时跨四类实体一起搜（用户往往只知道编码片段，不知道目标是什么类型），
   * 返回项带 entityType 供前端渲染类型标签。
   */
  async searchCandidates(
    workspaceId: string,
    entityType: string,
    q?: string,
  ): Promise<{ id: string; title: string; code: string | null; status: string | null; entityType: string }[]> {
    let types: string[];
    if (entityType === 'ALL') {
      types = Object.keys(this.ENTITY_MODEL);
    } else {
      this.entityModel(entityType); // 白名单校验：非法类型抛 400
      types = [entityType];
    }
    // 入参长度上限：q 走 query string，超长关键词会变成 DB 层长 LIKE 扫描
    const kw = q?.trim().slice(0, 100);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const where: any = { workspaceId, deletedAt: null };
    if (kw) {
      // 2026-12-01 修复：原来只搜 title，用户按编码（S-9 / F-2）搜永远空列表。
      // 实体编码是 {SLUG}-{P}-{SEQ}，敲片段是最自然的检索方式，必须把 code 纳入。
      where.OR = [
        { title: { contains: kw, mode: 'insensitive' } },
        { code: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const perType = await Promise.all(
      types.map(async (type) => {
        const model = this.ENTITY_MODEL[type];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows: any[] = await (this.prisma as any)[model].findMany({
          where,
          // 有关键词时多取一些，内存里按命中精度重排后再截断（否则 F-2 会被 F-20/F-21 挤掉）
          take: kw ? (types.length > 1 ? 20 : 50) : types.length > 1 ? 4 : 10,
          orderBy: { createdAt: 'desc' },
          select: { id: true, title: true, code: true, status: true },
        });
        return rows.map((row) => ({ ...row, entityType: type }));
      }),
    );

    const merged = perType.flat();
    if (!kw) return merged;

    const needle = kw.toLowerCase();
    const scored = merged.map((row, idx) => {
      const code = String(row.code ?? '').toLowerCase();
      const title = String(row.title ?? '').toLowerCase();
      let score = 0;
      if (code === needle) score += 1000;
      else if (code.endsWith(`-${needle}`)) score += 800; // CEDA-...-F-2 算强命中
      else if (code.includes(needle)) score += 600;
      if (title === needle) score += 500;
      else if (title.includes(needle)) score += 200;
      return { row, score, idx };
    });
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return scored.slice(0, 10).map((s) => s.row);
  }

  async findByEntity(workspaceId: string, entityType: string, entityId: string) {
    const relations = await this.prisma.entityRelation.findMany({
      where: {
        workspaceId,
        OR: [
          { sourceEntityType: entityType as any, sourceEntityId: entityId },
          { targetEntityType: entityType as any, targetEntityId: entityId },
        ],
      },
    });

    // Collect related entity IDs grouped by type to enable batch fetching
    const ideaIds: string[] = [];
    const featureIds: string[] = [];
    const storyIds: string[] = [];
    const supportIds: string[] = [];

    for (const rel of relations) {
      const isSource = rel.sourceEntityId === entityId;
      const relatedEntityType = isSource ? rel.targetEntityType : rel.sourceEntityType;
      const relatedEntityId = isSource ? rel.targetEntityId : rel.sourceEntityId;

      if (relatedEntityType === 'IDEA') ideaIds.push(relatedEntityId);
      else if (relatedEntityType === 'FEATURE') featureIds.push(relatedEntityId);
      else if (relatedEntityType === 'STORY') storyIds.push(relatedEntityId);
      else if (relatedEntityType === 'SUPPORT') supportIds.push(relatedEntityId);
    }

    // Batch query all entity types in parallel — 4 queries total regardless of relation count
    // 2026-12-01 审计修复：过滤软删实体。否则已删除的需求/功能仍以空标题出现在关联面板，
    // 点进去直接 404（幽灵条目）。关联行本身保留（硬删时由 DB 清理或下次修复处理）。
    const [ideas, features, stories, supports] = await Promise.all([
      ideaIds.length ? this.prisma.idea.findMany({ where: { id: { in: ideaIds }, deletedAt: null }, select: { id: true, title: true, code: true } }) : [],
      featureIds.length ? this.prisma.feature.findMany({ where: { id: { in: featureIds }, deletedAt: null }, select: { id: true, title: true, code: true } }) : [],
      storyIds.length ? this.prisma.story.findMany({ where: { id: { in: storyIds }, deletedAt: null }, select: { id: true, title: true, code: true } }) : [],
      supportIds.length ? this.prisma.support.findMany({ where: { id: { in: supportIds }, deletedAt: null }, select: { id: true, title: true, code: true } }) : [],
    ]);

    // Build ID→(title, code) maps for O(1) lookups
    const ideaMap = new Map(ideas.map(i => [i.id, i]));
    const featureMap = new Map(features.map(f => [f.id, f]));
    const storyMap = new Map(stories.map(s => [s.id, s]));
    const supportMap = new Map(supports.map(s => [s.id, s]));

    const result = relations.map((rel) => {
      const isSource = rel.sourceEntityId === entityId;
      const relatedEntityType = isSource ? rel.targetEntityType : rel.sourceEntityType;
      const relatedEntityId = isSource ? rel.targetEntityId : rel.sourceEntityId;

      // Map lookups — zero additional queries
      let relatedTitle = '';
      let relatedCode: string | null = null;
      if (relatedEntityType === 'IDEA') { relatedTitle = ideaMap.get(relatedEntityId)?.title ?? ''; relatedCode = ideaMap.get(relatedEntityId)?.code ?? null; }
      else if (relatedEntityType === 'FEATURE') { relatedTitle = featureMap.get(relatedEntityId)?.title ?? ''; relatedCode = featureMap.get(relatedEntityId)?.code ?? null; }
      else if (relatedEntityType === 'STORY') { relatedTitle = storyMap.get(relatedEntityId)?.title ?? ''; relatedCode = storyMap.get(relatedEntityId)?.code ?? null; }
      else if (relatedEntityType === 'SUPPORT') { relatedTitle = supportMap.get(relatedEntityId)?.title ?? ''; relatedCode = supportMap.get(relatedEntityId)?.code ?? null; }

      return {
        id: rel.id,
        relationType: rel.relationType,
        relatedEntityType,
        relatedEntityId,
        relatedTitle,
        relatedCode,
        direction: isSource ? 'target' : 'source',
      };
    });

    // 实体查不到（已软删 / 孤儿关联）→ 不展示，避免空标题行
    return result.filter((r) => r.relatedTitle !== '');
  }
}
