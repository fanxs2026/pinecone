import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcryptjs';

/**
 * 口令哈希与校验（scrypt 主体，兼容历史 bcrypt）。
 *
 * 从 auth.service 抽出来是因为 MfaService 也要校验"当前密码"（关闭双因子、
 * 敏感操作二次确认）——同一份 KDF 逻辑散在两处，早晚会漂移出安全缺口。
 *
 * 格式：`$scrypt$N$salt$hash`（N=cost，salt/hash 为 hex）
 */

// N=2^15 (32768), r=8, p=1, keylen=64（OWASP 2023 interactive 建议 N >= 2^15）
const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1 } as const;

// Node 默认 maxmem 32MB 装不下 N=32768/r=8（约 33.5MB），必须显式放宽
function scryptAsync(password: string, salt: Buffer, keylen: number, N: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, { N, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(32);
  const derivedKey = await scryptAsync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS.N);
  return `$scrypt$${SCRYPT_OPTIONS.N}$${salt.toString('hex')}$${derivedKey.toString('hex')}`;
}

/**
 * 校验口令。支持 scrypt（当前）与 bcrypt（历史）。
 * needsMigration=true 表示这次校验用的是弱参数/旧算法，调用方可透明升级。
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<{ valid: boolean; needsMigration: boolean }> {
  if (!storedHash) return { valid: false, needsMigration: false };

  if (storedHash.startsWith('$scrypt$')) {
    const [, , n, salt, expectedHash] = storedHash.split('$');
    const N = parseInt(n, 10) || SCRYPT_OPTIONS.N;
    const derivedKey = await scryptAsync(password, Buffer.from(salt, 'hex'), SCRYPT_KEYLEN, N);
    const valid = timingSafeEqual(derivedKey, Buffer.from(expectedHash, 'hex'));
    return { valid, needsMigration: valid && N < SCRYPT_OPTIONS.N };
  }

  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$')) {
    const valid = await bcrypt.compare(password, storedHash);
    return { valid, needsMigration: valid };
  }

  return { valid: false, needsMigration: false };
}
