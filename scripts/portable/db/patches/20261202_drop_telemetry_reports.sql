-- 2026-12-02：移除厂商侧匿名用量遥测表（存量库升级用）。
--
-- 全部为幂等 DDL，可重复执行。全新安装走 db/schema.sql，其中已不含本表。

DROP TABLE IF EXISTS public.telemetry_reports;
