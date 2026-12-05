-- 2026-12-05：Git link 幂等约束
-- 背景：旧实现靠 findFirst → update，单实例下幂等，但并发/多实例仍会重复插入。
-- 冒烟时发现同一 commit 已存在两条重复记录（历史脏数据）。
-- 先清理完全重复的行（保留 id 最小的一条），再加唯一约束。

DELETE FROM "github_links" a
USING "github_links" b
WHERE a.id > b.id
  AND a."configId" = b."configId"
  AND a."githubType" = b."githubType"
  AND a."entityId" = b."entityId"
  AND a."commitSha" IS NOT DISTINCT FROM b."commitSha"
  AND a."prNumber" IS NOT DISTINCT FROM b."prNumber";

CREATE UNIQUE INDEX IF NOT EXISTS "github_links_config_commit_entity_key"
  ON "github_links" ("configId", "githubType", "commitSha", "entityId");

CREATE UNIQUE INDEX IF NOT EXISTS "github_links_config_pr_entity_key"
  ON "github_links" ("configId", "githubType", "prNumber", "entityId");
