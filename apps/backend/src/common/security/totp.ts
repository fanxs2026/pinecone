/**
 * TOTP（RFC 6238）/ HOTP（RFC 4226）**零依赖**实现。
 *
 * 为什么不用 otpauth 之类的库：本项目的便携包要能在完全离线的内网机器上构建与审计，
 * 少一个运行时依赖就少一份供应链风险；算法本身只有 60 行，用 RFC 官方测试向量锁死行为
 * （见 totp.spec.ts），比"信任一个库"更可验证。
 *
 * 约定：
 * - 密钥以 Base32（RFC 4648，无填充）存储，20 字节 = 160 bit，与 Google Authenticator 一致
 * - 默认 6 位、30 秒步长、HMAC-SHA1（兼容性最好，各家 Authenticator 都认）
 * - 校验窗口 ±1 步（容许 30 秒时钟漂移），用 timingSafeEqual 防时序侧信道
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** 校验允许的时间步偏移（±1 步 = ±30s），再大就等于放水 */
export const TOTP_WINDOW = 1;

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = String(input || '')
    .replace(/=+$/, '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  if (!clean) throw new Error('empty base32 input');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('invalid base32 character: ' + ch);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 生成新密钥（Base32，默认 20 字节 = 160 bit 熵） */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

/** HOTP：counter 为 8 字节大端整数，动态截断取 digits 位 */
export function hotp(secretBase32: string, counter: number, digits = TOTP_DIGITS): string {
  const key = base32Decode(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const digest = createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(code % 10 ** digits).padStart(digits, '0');
}

/** TOTP：按时间步长换算成 counter */
export function totp(
  secretBase32: string,
  atMs: number = Date.now(),
  step = TOTP_PERIOD_SECONDS,
  digits = TOTP_DIGITS,
): string {
  const counter = Math.floor(atMs / 1000 / step);
  return hotp(secretBase32, counter, digits);
}

/**
 * 校验用户输入的动态码。
 * - 只接受纯数字且长度精确匹配（避免 " 123456 " 之类被放过）
 * - ±TOTP_WINDOW 步容错
 * - 定长比较走 timingSafeEqual
 */
export function verifyTotp(
  secretBase32: string,
  token: string,
  atMs: number = Date.now(),
  step = TOTP_PERIOD_SECONDS,
  window = TOTP_WINDOW,
  digits = TOTP_DIGITS,
): boolean {
  const input = String(token ?? '').trim();
  if (!/^\d+$/.test(input) || input.length !== digits) return false;

  const counter = Math.floor(atMs / 1000 / step);
  const given = Buffer.from(input);
  for (let i = -window; i <= window; i++) {
    let expected: string;
    try {
      expected = hotp(secretBase32, counter + i, digits);
    } catch {
      return false;
    }
    const expectedBuf = Buffer.from(expected);
    if (expectedBuf.length === given.length && timingSafeEqual(expectedBuf, given)) return true;
  }
  return false;
}

/** 生成 otpauth:// 链接，供前端渲染二维码 / 手工录入 */
export function buildOtpauthUrl(
  secretBase32: string,
  accountLabel: string,
  issuer = 'Pinecone',
): string {
  const label = encodeURIComponent(`${issuer}:${accountLabel}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
