--
-- Pinecone：新增工作区级 AI 配置表 workspace_ai_settings
--
-- 背景（2026-12-01）：
--   AI 能力从企业版移入社区版，配置粒度由「实例级 .env（AI_API_KEY）」改为
--   「工作区级 BYO Endpoint」——每个工作区可以用自己的 AI 账号。
--   新表承载 Base URL / 模型 / 加密后的 API Key。
--
-- 本补丁做什么：
--   1) 建表（IF NOT EXISTS）
--   2) 建 workspaceId 唯一索引
--   3) 补 workspace 外键（级联删除；workspaces 表不存在则跳过）
--
-- 全部幂等，可重复执行。存量库跑完即为「未配置 AI」状态，功能自动降级，
-- 不影响已有数据；用户可在 设置 → AI 服务 里自行填写。
--

CREATE TABLE IF NOT EXISTS public.workspace_ai_settings (
    "id"          uuid                          NOT NULL,
    "workspaceId" uuid                          NOT NULL,
    "baseUrl"     text                          NOT NULL DEFAULT 'https://api.openai.com/v1',
    "model"       text                          NOT NULL DEFAULT 'gpt-4o-mini',
    "apiKeyEnc"   text,
    "enabled"     boolean                       NOT NULL DEFAULT true,
    "updatedById" uuid,
    "createdAt"   timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workspace_ai_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_ai_settings_workspaceId_key"
    ON public.workspace_ai_settings ("workspaceId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'workspace_ai_settings_workspaceId_fkey'
    ) AND to_regclass('public.workspaces') IS NOT NULL THEN
        ALTER TABLE public.workspace_ai_settings
            ADD CONSTRAINT "workspace_ai_settings_workspaceId_fkey"
            FOREIGN KEY ("workspaceId") REFERENCES public.workspaces ("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
        RAISE NOTICE 'workspace_ai_settings: 外键已补';
    ELSE
        RAISE NOTICE 'workspace_ai_settings: 外键已存在或 workspaces 表缺失，跳过';
    END IF;
END $$;
