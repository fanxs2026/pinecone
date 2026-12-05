import { parseDsl } from './dsl-parser';

/**
 * DSL 解析回归（2026-12-05）。
 * 原则：能解析的必须准确，不能解析的必须报错——不猜。
 */
describe('parseDsl', () => {
  it('解析组合条件与裸关键词', () => {
    const { filter, errors } = parseDsl('is:open assignee:me overdue:true type:story 登录');
    expect(errors).toEqual([]);
    expect(filter).toMatchObject({
      state: 'open',
      assignee: 'me',
      overdue: true,
      entityTypes: ['STORY'],
      text: '登录',
    });
  });

  it('多个裸词合并为 text', () => {
    const { filter } = parseDsl('登录 超时');
    expect(filter.text).toBe('登录 超时');
  });

  it('未知字段报错，其他条件仍然生效', () => {
    const { filter, errors } = parseDsl('foo:bar is:open');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('未知字段');
    expect(filter.state).toBe('open');
  });

  it('is 只接受 open / done / blocked', () => {
    const { filter, errors } = parseDsl('is:closed');
    expect(filter.state).toBeUndefined();
    expect(errors[0]).toContain('open / done / blocked');
  });

  it('type 支持多值与大小写', () => {
    const { filter } = parseDsl('type:story,FEATURE');
    expect(filter.entityTypes).toEqual(['STORY', 'FEATURE']);
  });

  it('priority 非法值被剔除并报错', () => {
    const { filter, errors } = parseDsl('priority:p1,P9');
    expect(filter.priority).toEqual(['P1']);
    expect(errors[0]).toContain('P9');
  });

  it('severity 走白名单', () => {
    const { filter, errors } = parseDsl('severity:critical,unknown');
    expect(filter.severity).toEqual(['CRITICAL']);
    expect(errors[0]).toContain('UNKNOWN');
  });

  it('due / updated 只接受 Nd 格式', () => {
    const ok = parseDsl('due:7d updated:14d');
    expect(ok.errors).toEqual([]);
    expect(ok.filter.dueWithinDays).toBe(7);
    expect(ok.filter.updatedWithinDays).toBe(14);

    const bad = parseDsl('due:tomorrow');
    expect(bad.filter.dueWithinDays).toBeUndefined();
    expect(bad.errors[0]).toContain('due:7d');
  });

  it('limit 越界报错', () => {
    const { filter, errors } = parseDsl('limit:500');
    expect(filter.limit).toBeUndefined();
    expect(errors[0]).toContain('1–100');
  });

  it('空字符串不产生条件', () => {
    const { filter, errors } = parseDsl('   ');
    expect(errors).toEqual([]);
    expect(filter).toEqual({});
  });
});
