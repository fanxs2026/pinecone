-- 2026-12-02：移除实例心跳表。
--
-- 背景：`instance_heartbeats` 由 `GET /telemetry/updates/check` 的 upsert 写入，
-- 唯一读取方是已被删除的厂商侧「活跃实例」面板 —— 全仓无任何读取调用。
-- 更新检查改为读取公开 version.json 后，本表不再有写入方，故整体移除。
--
-- 幂等：IF EXISTS，重复执行安全。

DROP TABLE IF EXISTS "instance_heartbeats";
