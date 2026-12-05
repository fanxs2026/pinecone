import {
  base32Encode,
  base32Decode,
  hotp,
  totp,
  verifyTotp,
  generateTotpSecret,
  buildOtpauthUrl,
} from './totp';

/**
 * 用 RFC 官方测试向量锁死算法行为——这是"自实现不用库"的唯一可信依据。
 * 向量对不上就说明实现错了，不需要人工复核代码。
 */
describe('TOTP / HOTP（RFC 4226 & RFC 6238 测试向量）', () => {
  // RFC 4226 / 6238 的共享密钥："12345678901234567890"（ASCII 20 字节）
  const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

  it('Base32 编解码可往返', () => {
    const raw = Buffer.from('12345678901234567890', 'ascii');
    expect(base32Encode(raw)).toBe(SECRET);
    expect(base32Decode(SECRET).toString('ascii')).toBe('12345678901234567890');
  });

  it('Base32 解码容忍小写、空格与填充符', () => {
    expect(base32Decode(SECRET.toLowerCase()).toString('ascii')).toBe('12345678901234567890');
    expect(base32Decode('GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ').toString('ascii')).toBe(
      '12345678901234567890',
    );
    expect(base32Decode(SECRET + '====').toString('ascii')).toBe('12345678901234567890');
  });

  it('HOTP 前 10 个计数器与 RFC 4226 附录 D 一致', () => {
    const expected = [
      '755224', '287082', '359152', '969429', '338314',
      '254676', '287922', '162583', '399871', '520489',
    ];
    expected.forEach((code, counter) => {
      expect(hotp(SECRET, counter, 6)).toBe(code);
    });
  });

  it('TOTP 与 RFC 6238 附录 B 一致（SHA1，8 位）', () => {
    const vectors: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];
    for (const [sec, code] of vectors) {
      expect(totp(SECRET, sec * 1000, 30, 8)).toBe(code);
    }
  });

  it('verifyTotp 接受当前步、容忍 ±1 步，拒绝越界与畸形输入', () => {
    const at = 1111111111 * 1000;
    const now = totp(SECRET, at);
    expect(verifyTotp(SECRET, now, at)).toBe(true);
    // 上一步 / 下一步仍接受（时钟漂移容错）
    expect(verifyTotp(SECRET, totp(SECRET, at - 30_000), at)).toBe(true);
    expect(verifyTotp(SECRET, totp(SECRET, at + 30_000), at)).toBe(true);
    // 两步之外拒绝
    expect(verifyTotp(SECRET, totp(SECRET, at - 90_000), at)).toBe(false);
    // 位数不对 / 非数字 / 空值
    expect(verifyTotp(SECRET, '12345', at)).toBe(false);
    expect(verifyTotp(SECRET, 'abcdef', at)).toBe(false);
    expect(verifyTotp(SECRET, '', at)).toBe(false);
    expect(verifyTotp(SECRET, '  ' + now + ' ', at)).toBe(true); // 容忍首尾空白
  });

  it('generateTotpSecret 每次不同且为合法 Base32', () => {
    const a = generateTotpSecret();
    const b = generateTotpSecret();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(a).length).toBe(20);
  });

  it('otpauth URL 含必需参数且做过编码', () => {
    const url = buildOtpauthUrl(SECRET, 'fanxs@126.com', 'Pinecone');
    expect(url.startsWith('otpauth://totp/')).toBe(true);
    expect(url).toContain('secret=' + SECRET);
    expect(url).toContain('issuer=Pinecone');
    expect(url).toContain('digits=6');
    expect(url).toContain('period=30');
    expect(url).toContain(encodeURIComponent('Pinecone:fanxs@126.com'));
  });
});
