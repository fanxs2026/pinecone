import { EntityQueryService } from './entity-query.service';
import { parseDsl } from './dsl-parser';

/**
 * 结构化查询执行层回归（2026-12-05）。
 * 重点：终态定义（Support 只有 CLOSED 算完成）、字段能力跳过、团队隔离、assignee:me。
 */
describe('EntityQueryService', () => {
  const make = () => {
    const prisma: any = {
      teamMember: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findFirst: jest.fn() },
      story: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      feature: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      support: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      idea: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
    };
    return { svc: new EntityQueryService(prisma as never), prisma };
  };

  const run = (svc: EntityQueryService, dsl: string, role = 'ADMIN') => {
    const { filter } = parseDsl(dsl);
    return svc.run('ws-1', filter, { userId: 'u1', role });
  };

  beforeEach(() => jest.clearAllMocks());

  it('is:open：Support 只把 CLOSED 当终态（IN_REVIEW 仍算未完成）', async () => {
    const { svc, prisma } = make();
    await run(svc, 'is:open type:support');
    const where = prisma.support.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ notIn: ['CLOSED'] });
    // Story 的终态是 DONE，不受 Support 影响
    expect(prisma.story.findMany).not.toHaveBeenCalled();
  });

  it('is:done：IDEA 的终态包含 SHIPPED / REJECTED 等', async () => {
    const { svc, prisma } = make();
    await run(svc, 'is:done type:idea');
    const where = prisma.idea.findMany.mock.calls[0][0].where;
    expect(where.status.in).toEqual(
      expect.arrayContaining(['SHIPPED', 'REJECTED', 'ALREADY_EXISTING', 'DUPLICATED']),
    );
  });

  it('overdue：Idea 无到期日字段 → 跳过并给出 warning', async () => {
    const { svc, prisma } = make();
    const r = await run(svc, 'overdue:true');
    expect(prisma.idea.findMany).not.toHaveBeenCalled();
    expect(r.warnings.some((w) => w.includes('IDEA'))).toBe(true);
    // Story 仍参与
    expect(prisma.story.findMany).toHaveBeenCalled();
    expect(prisma.story.findMany.mock.calls[0][0].where.dueDate.lt).toBeInstanceOf(Date);
  });

  it('overdue 未显式指定状态时排除终态', async () => {
    const { svc, prisma } = make();
    await run(svc, 'overdue:true type:story');
    const where = prisma.story.findMany.mock.calls[0][0].where;
    expect(where.status).toEqual({ notIn: ['DONE'] });
  });

  it('assignee:me 解析为当前用户', async () => {
    const { svc, prisma } = make();
    await run(svc, 'assignee:me type:story');
    expect(prisma.story.findMany.mock.calls[0][0].where.assigneeId).toBe('u1');
  });

  it('非 ADMIN 叠加团队隔离', async () => {
    const { svc, prisma } = make();
    prisma.teamMember.findMany.mockResolvedValue([{ teamId: 'team-1' }]);
    await run(svc, 'is:open type:story', 'MEMBER');
    const where = prisma.story.findMany.mock.calls[0][0].where;
    expect(where.AND[0].OR).toEqual([{ teamId: null }, { teamId: { in: ['team-1'] } }]);
  });

  it('ADMIN 不加团队隔离', async () => {
    const { svc, prisma } = make();
    await run(svc, 'is:open type:story', 'ADMIN');
    const where = prisma.story.findMany.mock.calls[0][0].where;
    expect(where.AND).toBeUndefined();
  });

  it('priority 对 Support 跳过并提示', async () => {
    const { svc, prisma } = make();
    const r = await run(svc, 'priority:p1');
    expect(prisma.support.findMany).not.toHaveBeenCalled();
    expect(r.warnings.some((w) => w.includes('SUPPORT'))).toBe(true);
    expect(prisma.story.findMany.mock.calls[0][0].where.priority).toEqual({ in: ['P1'] });
  });

  it('limit 上限 100', async () => {
    const { svc, prisma } = make();
    await run(svc, 'is:open limit:500');
    expect(prisma.story.findMany.mock.calls[0][0].take).toBeLessThanOrEqual(100);
  });
});
