-- 2026-12-05：Git 入站下沉社区版 + 出站回写所需字段
-- accessTokenEnc：出站调用 GitHub/GitLab API 的 token（AES-256-GCM 密文，可空）
-- statusMap：PR 事件到实体状态的可选映射（默认逻辑在 service 内，DB 覆盖优先）
ALTER TABLE "github_configs" ADD COLUMN IF NOT EXISTS "accessTokenEnc" TEXT;
ALTER TABLE "github_configs" ADD COLUMN IF NOT EXISTS "statusMap" JSONB;
