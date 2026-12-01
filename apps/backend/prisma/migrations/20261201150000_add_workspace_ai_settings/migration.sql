-- 2026-12-01：工作区级 AI（BYO Endpoint）配置
-- 个人用户自带 AI 账号：Base URL / 模型 / 加密 API Key 由工作区 ADMIN 配置
-- 幂等写法：可重复执行（IF NOT EXISTS）

CREATE TABLE IF NOT EXISTS "workspace_ai_settings" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "baseUrl" TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
    "model" TEXT NOT NULL DEFAULT 'gpt-4o-mini',
    "apiKeyEnc" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_ai_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_ai_settings_workspaceId_key"
    ON "workspace_ai_settings"("workspaceId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'workspace_ai_settings_workspaceId_fkey'
    ) THEN
        ALTER TABLE "workspace_ai_settings"
            ADD CONSTRAINT "workspace_ai_settings_workspaceId_fkey"
            FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- 应用账号 DML 权限（部署库若不存在该角色则跳过，交由运维环境处理）
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pinecone_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "workspace_ai_settings" TO pinecone_app;
    END IF;
END $$;
