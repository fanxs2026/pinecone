--
-- Pinecone：三级等保加固 + VCS/Slack 集成（存量便携库升级补丁）
--
-- 背景（2026-12-05）：
--   schema.sql 是 pg_dump 快照，落后于这三批迁移 →
--     ① 20261204100000_add_security_hardening  users 双因子/锁定字段 + 3 张表
--     ② 20261205093000_vcs_outbound_fields     github_configs 出站字段
--     ③ 20261205101500_vcs_links_idempotency   github_links 幂等唯一约束
--     ④ 20261205110000_slack_connections       slack_connections 表
--   便携库缺这些结构 → 运行期 P2022「column does not exist」→ 前端只显示
--   internal server error；登录鉴权链路（Session/MFA/锁定）更是直接 500。
--
-- 本补丁做什么：
--   1) users 补 7 个等保字段（TOTP / 口令有效期 / 失败锁定）
--   2) github_configs 补 accessTokenEnc / statusMap
--   3) github_links 去重后补 2 个唯一约束（同一 commit/PR 对同一实体只留一条）
--   4) 建 password_history / sessions / audit_logs / slack_connections 四张表
--      （含索引、外键；audit_logs.seq 用 IDENTITY，无需单独授权序列）
--
-- 全部幂等，可重复执行。存量库跑完即为「已加固但未启用双因子」状态，
-- MFA 默认关闭、会话表为空（旧 token 无 sid，按无会话处理），不锁死任何账号。
--

--
-- ① users：等保加固字段
--
ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS "totpSecret"         text,
    ADD COLUMN IF NOT EXISTS "totpEnabled"        boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "totpRecoveryCodes"  text[] NOT NULL DEFAULT ARRAY[]::text[],
    ADD COLUMN IF NOT EXISTS "totpEnrolledAt"     timestamp(3) without time zone,
    ADD COLUMN IF NOT EXISTS "passwordChangedAt"  timestamp(3) without time zone,
    ADD COLUMN IF NOT EXISTS "failedLoginCount"   integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "lockedUntil"        timestamp(3) without time zone;

--
-- ② github_configs：出站回写字段（token 为 AES-256-GCM 密文，可空 = 只入站）
--
ALTER TABLE public.github_configs
    ADD COLUMN IF NOT EXISTS "accessTokenEnc" text,
    ADD COLUMN IF NOT EXISTS "statusMap"      jsonb;

--
-- ③ github_links：幂等约束（先清理完全重复行，保留 id 最小的一条）
--
DELETE FROM public.github_links a
 USING public.github_links b
 WHERE a.id > b.id
   AND a."configId"   = b."configId"
   AND a."githubType" = b."githubType"
   AND a."entityId"   = b."entityId"
   AND a."commitSha"  IS NOT DISTINCT FROM b."commitSha"
   AND a."prNumber"   IS NOT DISTINCT FROM b."prNumber";

CREATE UNIQUE INDEX IF NOT EXISTS "github_links_config_commit_entity_key"
    ON public.github_links ("configId", "githubType", "commitSha", "entityId");

CREATE UNIQUE INDEX IF NOT EXISTS "github_links_config_pr_entity_key"
    ON public.github_links ("configId", "githubType", "prNumber", "entityId");

--
-- ④ password_history：口令历史（等保 8.1.4.1 不得复用最近 N 次口令）
--
CREATE TABLE IF NOT EXISTS public.password_history (
    "id"           uuid                     NOT NULL DEFAULT gen_random_uuid(),
    "userId"       uuid                     NOT NULL,
    "passwordHash" text                     NOT NULL,
    "createdAt"    timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "password_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "password_history_userId_createdAt_idx"
    ON public.password_history ("userId", "createdAt");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'password_history_userId_fkey')
       AND to_regclass('public.users') IS NOT NULL THEN
        ALTER TABLE public.password_history
            ADD CONSTRAINT "password_history_userId_fkey"
            FOREIGN KEY ("userId") REFERENCES public.users ("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

--
-- ⑤ sessions：登录会话（空闲超时 + 绝对超时 + 主动注销；access token 带 sid）
--
CREATE TABLE IF NOT EXISTS public.sessions (
    "id"               uuid                     NOT NULL DEFAULT gen_random_uuid(),
    "userId"           uuid                     NOT NULL,
    "ip"               text,
    "userAgent"        text,
    "mfaVerified"      boolean                  NOT NULL DEFAULT false,
    "refreshTokenHash" text,
    "createdAt"        timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt"       timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt"        timestamp(3) without time zone,
    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

ALTER TABLE public.sessions ADD COLUMN IF NOT EXISTS "refreshTokenHash" text;

CREATE UNIQUE INDEX IF NOT EXISTS "sessions_refreshTokenHash_key"
    ON public.sessions ("refreshTokenHash");
CREATE INDEX IF NOT EXISTS "sessions_userId_idx"    ON public.sessions ("userId");
CREATE INDEX IF NOT EXISTS "sessions_lastSeenAt_idx" ON public.sessions ("lastSeenAt");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sessions_userId_fkey')
       AND to_regclass('public.users') IS NOT NULL THEN
        ALTER TABLE public.sessions
            ADD CONSTRAINT "sessions_userId_fkey"
            FOREIGN KEY ("userId") REFERENCES public.users ("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

--
-- ⑥ audit_logs：审计日志（哈希链防篡改；seq 用 IDENTITY，不依赖单独序列授权）
--
CREATE TABLE IF NOT EXISTS public.audit_logs (
    "id"         uuid                     NOT NULL DEFAULT gen_random_uuid(),
    "seq"        integer                  NOT NULL GENERATED BY DEFAULT AS IDENTITY,
    "at"         timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId"    uuid,
    "actorEmail" text,
    "action"     text                     NOT NULL,
    "category"   text                     NOT NULL DEFAULT 'AUTH',
    "targetType" text,
    "targetId"   text,
    "result"     text                     NOT NULL DEFAULT 'SUCCESS',
    "ip"         text,
    "userAgent"  text,
    "detail"     jsonb,
    "prevHash"   text,
    "hash"       text                     NOT NULL,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_seq_key"          ON public.audit_logs ("seq");
CREATE INDEX IF NOT EXISTS "audit_logs_at_idx"                  ON public.audit_logs ("at");
CREATE INDEX IF NOT EXISTS "audit_logs_actorId_at_idx"          ON public.audit_logs ("actorId", "at");
CREATE INDEX IF NOT EXISTS "audit_logs_category_at_idx"         ON public.audit_logs ("category", "at");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_logs_actorId_fkey')
       AND to_regclass('public.users') IS NOT NULL THEN
        ALTER TABLE public.audit_logs
            ADD CONSTRAINT "audit_logs_actorId_fkey"
            FOREIGN KEY ("actorId") REFERENCES public.users ("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

--
-- ⑦ slack_connections：Slack 双向集成（一个 Slack 团队绑定一个工作区）
--
CREATE TABLE IF NOT EXISTS public.slack_connections (
    "id"               uuid                     NOT NULL DEFAULT gen_random_uuid(),
    "workspaceId"      uuid                     NOT NULL,
    "teamId"           text                     NOT NULL,
    "teamName"         text,
    "botTokenEnc"      text                     NOT NULL,
    "signingSecretEnc" text,
    "defaultChannelId" text,
    "enabled"          boolean                  NOT NULL DEFAULT true,
    "createdById"      uuid                     NOT NULL,
    "createdAt"        timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"        timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "slack_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "slack_connections_workspaceId_key"
    ON public.slack_connections ("workspaceId");
CREATE UNIQUE INDEX IF NOT EXISTS "slack_connections_teamId_key"
    ON public.slack_connections ("teamId");

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'slack_connections_workspaceId_fkey')
       AND to_regclass('public.workspaces') IS NOT NULL THEN
        ALTER TABLE public.slack_connections
            ADD CONSTRAINT "slack_connections_workspaceId_fkey"
            FOREIGN KEY ("workspaceId") REFERENCES public.workspaces ("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'slack_connections_createdById_fkey')
       AND to_regclass('public.users') IS NOT NULL THEN
        ALTER TABLE public.slack_connections
            ADD CONSTRAINT "slack_connections_createdById_fkey"
            FOREIGN KEY ("createdById") REFERENCES public.users ("id")
            ON DELETE RESTRICT ON UPDATE CASCADE;
    END IF;
END $$;

--
-- ⑧ 新表授权（运行期用 pinecone_app，角色不存在则跳过，便于非便携环境复用）
--
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pinecone_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE
            ON TABLE public.password_history, public.sessions, public.audit_logs, public.slack_connections
            TO pinecone_app;
    END IF;
END $$;
