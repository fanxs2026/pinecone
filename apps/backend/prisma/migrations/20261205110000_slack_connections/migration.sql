-- 2026-12-05：Slack 双向集成连接表
-- 一个 Slack 团队绑定一个 Pinecone 工作区；token / signing secret 均为 AES-GCM 密文。

CREATE TABLE IF NOT EXISTS "slack_connections" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "teamId" TEXT NOT NULL,
    "teamName" TEXT,
    "botTokenEnc" TEXT NOT NULL,
    "signingSecretEnc" TEXT,
    "defaultChannelId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "slack_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "slack_connections_workspaceId_key"
    ON "slack_connections" ("workspaceId");
CREATE UNIQUE INDEX IF NOT EXISTS "slack_connections_teamId_key"
    ON "slack_connections" ("teamId");

ALTER TABLE "slack_connections"
    ADD CONSTRAINT "slack_connections_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "slack_connections"
    ADD CONSTRAINT "slack_connections_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE, DELETE ON "slack_connections" TO pinecone_app;
