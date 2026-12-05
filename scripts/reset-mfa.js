#!/usr/bin/env node
/**
 * 双因子（TOTP）救援脚本 —— 服务器端兜底。
 *
 * 适用场景：用户手机丢了、恢复码也用完，登不进去 → 管理面那个「重置 MFA」按钮
 * 他也用不了（那需要先登录）。此时运维在服务器上直接跑这个脚本。
 * 尤其是「唯一的平台管理员把自己的 MFA 弄丢」——这是唯一出路。
 *
 * 用法（在项目根目录执行，需先 pnpm --filter backend build）：
 *   node scripts/reset-mfa.js --list                 列出已绑定双因子的账号
 *   node scripts/reset-mfa.js --email=someone@x.com  重置指定账号（同时踢掉其全部会话）
 *   node scripts/reset-mfa.js --email=... --dry-run  只看不做
 *
 * 审计：直接复用后端编译产物里的 computeAuditHash + 同一把 advisory lock，
 * 保证写入的记录能被 /admin/audit/verify 正常校验（自己另写一套哈希必然对不上链）。
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const BACKEND = path.join(ROOT, 'apps', 'backend');

function fail(msg) {
  console.error('[reset-mfa] ' + msg);
  process.exit(1);
}

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  const dotenvPath = path.join(BACKEND, 'node_modules', 'dotenv');
  if (fs.existsSync(dotenvPath)) {
    require(dotenvPath).config({ path: envPath, quiet: true });
    return;
  }
  // 便携包的生产依赖是精简过的，可能没有 dotenv —— 退化为自己解析 KEY=VALUE。
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = val;
  }
}

function parseArgs(argv) {
  const out = { email: '', list: false, dryRun: false };
  for (const a of argv) {
    if (a === '--list') out.list = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a.startsWith('--email=')) out.email = a.slice('--email='.length).trim();
    else if (a === '-h' || a === '--help') {
      console.log('用法: node scripts/reset-mfa.js --list | --email=<邮箱> [--dry-run]');
      process.exit(0);
    }
  }
  return out;
}

function loadPrisma() {
  const clientPath = path.join(BACKEND, 'dist', 'generated', 'client');
  const adapterPath = path.join(BACKEND, 'node_modules', '@prisma', 'adapter-pg');
  const auditPath = path.join(BACKEND, 'dist', 'modules', 'audit', 'audit.service.js');
  if (!fs.existsSync(path.join(BACKEND, 'dist', 'main.js'))) {
    fail('未找到编译产物，请先执行: pnpm --filter backend build');
  }
  try {
    const { PrismaClient } = require(clientPath);
    const { PrismaPg } = require(adapterPath);
    const { computeAuditHash } = require(auditPath);
    return { PrismaClient, PrismaPg, computeAuditHash };
  } catch (e) {
    fail('加载后端产物失败（' + e.message + '），请先执行: pnpm --filter backend build');
  }
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const conn = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!conn) fail('未配置 DATABASE_URL / DIRECT_URL（检查项目根 .env）');

  const { PrismaClient, PrismaPg, computeAuditHash } = loadPrisma();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: conn }) });

  try {
    if (args.list || !args.email) {
      const rows = await prisma.user.findMany({
        where: { totpEnabled: true },
        select: { email: true, name: true, totpEnrolledAt: true, isSystemAdmin: true },
        orderBy: { totpEnrolledAt: 'desc' },
      });
      if (rows.length === 0) console.log('当前没有启用双因子的账号。');
      else {
        console.log('已启用双因子的账号：');
        for (const r of rows) {
          console.log(
            `  ${r.email}${r.isSystemAdmin ? ' [平台管理员]' : ''}  绑定于 ${r.totpEnrolledAt?.toISOString() ?? '-'}`,
          );
        }
      }
      if (!args.email) console.log('\n重置某个账号：node scripts/reset-mfa.js --email=<邮箱>');
      return;
    }

    const email = args.email.toLowerCase().trim();
    const user = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, totpEnabled: true },
    });
    if (!user) fail(`账号不存在: ${email}`);
    if (!user.totpEnabled) {
      console.log(`${user.email} 未启用双因子，无需重置。`);
      return;
    }
    if (args.dryRun) {
      console.log(`[dry-run] 将重置 ${user.email} 的双因子并撤销其全部会话（未执行）。`);
      return;
    }

    const now = new Date();
    const revoked = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          totpEnabled: false,
          totpSecret: null,
          totpRecoveryCodes: [],
          totpEnrolledAt: null,
        },
      });
      const r = await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });

      // 与 AuditService.log 完全一致的写入逻辑（含 advisory lock 与哈希链）
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock($1::bigint)', 981237461);
      const tail = await tx.auditLog.findFirst({ orderBy: { seq: 'desc' }, select: { hash: true } });
      const prevHash = tail?.hash ?? null;
      const row = {
        at: now,
        actorId: null,
        actorEmail: 'cli',
        action: 'MFA_RESET_BY_CLI',
        category: 'SYSTEM',
        targetType: 'USER',
        targetId: user.id,
        result: 'SUCCESS',
        ip: 'cli',
        detail: { via: 'cli', revokedSessions: r.count },
      };
      await tx.auditLog.create({
        data: { ...row, detail: row.detail, prevHash, hash: computeAuditHash(prevHash, row) },
      });
      return r.count;
    });

    console.log(`✔ 已重置 ${user.email} 的双因子，撤销 ${revoked} 个会话。`);
    console.log('  该用户现在可只用密码登录，建议登录后立刻重新绑定。');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => fail(e.message));
