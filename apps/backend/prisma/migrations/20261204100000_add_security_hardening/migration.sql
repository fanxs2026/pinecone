-- 三级等保加固（2026-12-04）
-- 1) 用户表：TOTP 双因子字段 + 口令有效期 + 登录失败锁定
-- 2) 口令历史表（防口令复用）
-- 3) 会话表（空闲超时 / 绝对超时 / 主动注销）
-- 4) 审计日志表（独立留存 + 哈希链防篡改）
--
-- 幂等：全部 IF NOT EXISTS，可重复执行。

-- ---------------------------------------------------------------- users
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "totpSecret" TEXT,
  ADD COLUMN IF NOT EXISTS "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "totpRecoveryCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "totpEnrolledAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "passwordChangedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lockedUntil" TIMESTAMP(3);

-- --------------------------------------------------------- password_history
CREATE TABLE IF NOT EXISTS "password_history" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId"       UUID NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "password_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "password_history_userId_createdAt_idx"
  ON "password_history" ("userId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'password_history_userId_fkey'
  ) THEN
    ALTER TABLE "password_history"
      ADD CONSTRAINT "password_history_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- ---------------------------------------------------------------- sessions
CREATE TABLE IF NOT EXISTS "sessions" (
  "id"          UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId"      UUID NOT NULL,
  "ip"          TEXT,
  "userAgent"   TEXT,
  "mfaVerified" BOOLEAN NOT NULL DEFAULT false,
  "refreshTokenHash" TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastSeenAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt"   TIMESTAMP(3),
  CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "sessions" ADD COLUMN IF NOT EXISTS "refreshTokenHash" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "sessions_refreshTokenHash_key" ON "sessions" ("refreshTokenHash");

CREATE INDEX IF NOT EXISTS "sessions_userId_idx" ON "sessions" ("userId");
CREATE INDEX IF NOT EXISTS "sessions_lastSeenAt_idx" ON "sessions" ("lastSeenAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_userId_fkey') THEN
    ALTER TABLE "sessions"
      ADD CONSTRAINT "sessions_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- -------------------------------------------------------------- audit_logs
CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "seq"        SERIAL NOT NULL,
  "at"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "actorId"    UUID,
  "actorEmail" TEXT,
  "action"     TEXT NOT NULL,
  "category"   TEXT NOT NULL DEFAULT 'AUTH',
  "targetType" TEXT,
  "targetId"   TEXT,
  "result"     TEXT NOT NULL DEFAULT 'SUCCESS',
  "ip"         TEXT,
  "userAgent"  TEXT,
  "detail"     JSONB,
  "prevHash"   TEXT,
  "hash"       TEXT NOT NULL,
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_seq_key" ON "audit_logs" ("seq");
CREATE INDEX IF NOT EXISTS "audit_logs_at_idx" ON "audit_logs" ("at");
CREATE INDEX IF NOT EXISTS "audit_logs_actorId_at_idx" ON "audit_logs" ("actorId", "at");
CREATE INDEX IF NOT EXISTS "audit_logs_category_at_idx" ON "audit_logs" ("category", "at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_actorId_fkey') THEN
    ALTER TABLE "audit_logs"
      ADD CONSTRAINT "audit_logs_actorId_fkey"
      FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- ------------------------------------------------------------- grants
-- 运行期用 pinecone_app（DML）；建表/DDL 用 pinecone_admin。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pinecone_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON "password_history", "sessions", "audit_logs" TO pinecone_app';
    EXECUTE 'GRANT USAGE, SELECT ON SEQUENCE "audit_logs_seq_seq" TO pinecone_app';
  END IF;
END $$;
