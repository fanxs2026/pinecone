import { computeAuditHash } from './audit.service';

/**
 * 审计防篡改的核心是哈希链，这里把"什么会变、什么不会变"钉死：
 * - 内容改一个字 → hash 变 → verifyChain 报 HASH_MISMATCH
 * - detail 的 key 顺序不影响 → 说明规范化正确（否则误报满天飞，运维会关掉校验）
 * - prevHash 参与计算 → 删掉中间一条 → 后一条 link 断 → 报 BROKEN_LINK
 */
describe('Audit hash chain', () => {
  const base = {
    at: new Date('2026-12-04T02:00:00.000Z'),
    actorId: 'u1',
    actorEmail: 'a@b.com',
    action: 'LOGIN_SUCCESS',
    category: 'AUTH',
    targetType: null,
    targetId: null,
    result: 'SUCCESS',
    ip: '127.0.0.1',
    detail: { sessionId: 's1', mfa: false },
  };

  it('同一内容算出同一 hash', () => {
    expect(computeAuditHash(null, base)).toBe(computeAuditHash(null, base));
  });

  it('detail 的 key 顺序不影响结果', () => {
    const reordered = { ...base, detail: { mfa: false, sessionId: 's1' } };
    expect(computeAuditHash(null, reordered)).toBe(computeAuditHash(null, base));
  });

  it('任意字段被改 → hash 变化（可被检出）', () => {
    const original = computeAuditHash(null, base);
    expect(computeAuditHash(null, { ...base, action: 'LOGIN_FAILED' })).not.toBe(original);
    expect(computeAuditHash(null, { ...base, actorId: 'u2' })).not.toBe(original);
    expect(computeAuditHash(null, { ...base, at: new Date('2026-12-04T02:00:01.000Z') })).not.toBe(original);
    expect(computeAuditHash(null, { ...base, detail: { sessionId: 's1', mfa: true } })).not.toBe(original);
    expect(computeAuditHash(null, { ...base, ip: '10.0.0.1' })).not.toBe(original);
  });

  it('prevHash 参与计算 → 同内容在不同链位置得到不同 hash', () => {
    const h1 = computeAuditHash(null, base);
    const h2 = computeAuditHash('deadbeef', base);
    expect(h1).not.toBe(h2);
  });

  it('链式拼接可复算（模拟 verifyChain 逐条校验）', () => {
    const rows = [
      { ...base, action: 'A' },
      { ...base, action: 'B' },
      { ...base, action: 'C' },
    ];
    let prev: string | null = null;
    const chain: string[] = [];
    for (const r of rows) {
      prev = computeAuditHash(prev, r);
      chain.push(prev);
    }
    // 复算
    let replay: string | null = null;
    for (let i = 0; i < rows.length; i++) {
      replay = computeAuditHash(replay, rows[i]);
      expect(replay).toBe(chain[i]);
    }
    // 篡改中间一条 → 后续全部对不上（链的"雪崩"特性）
    const tampered = [rows[0], { ...rows[1], action: 'TAMPERED' }, rows[2]];
    let bad: string | null = null;
    bad = computeAuditHash(bad, tampered[0]);
    bad = computeAuditHash(bad, tampered[1]);
    expect(bad).not.toBe(chain[1]);
  });
});
