# Pinecone · 企业需求管理平台

> 中文版 README。英文主版请见 [README.md](./README.md)。

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.1.0-green.svg)]()
[![CI](https://img.shields.io/badge/CI-passing-brightgreen.svg)]()

Pinecone 是一个面向企业的需求管理平台，覆盖**需求、特性、任务、支持单**的全生命周期管理，并延伸出完整的**产品发现层（客户反馈门户 / 投票 / 主题聚合 / 优先级评分 RICE·ICE）、测试闭环（用例 / 执行 / 计划 / CI 集成 / 手动走查）、开放平台（MCP Server / Webhook / Git 与 Slack 双向同步 / CSV 导入 / 结构化查询 DSL）、企业集成（SSO OIDC·SAML + SCIM 预配）、治理安全（MFA / 审计 / 加密备份 / 回收站）与智能化体验（AI 工作区问答 / 预览确认式 AI 执行 / PWA / 甘特 / 公开路线图叙事）**。AI 能力已开放到社区版，采用工作区级 BYO 配置（每个工作区填自己的模型端点与 Key）。

---

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [架构](#架构)
- [快速开始](#快速开始)
  - [Windows 便携版部署（推荐）](#1-windows-便携版部署推荐)
  - [Docker Compose 自建部署（可选）](#2-docker-compose-自建部署可选)
  - [本地开发（从源码）](#3-本地开发从源码)
- [环境变量](#环境变量)
- [目录结构](#目录结构)
- [常用命令](#常用命令)
- [测试与 CI](#测试与-ci)
- [文档索引](#文档索引)
- [许可证](#许可证)

---

## 功能特性

### 核心实体与协作
- **四类实体全生命周期**：Idea（需求）/ Feature（特性）/ Story（任务）/ Support（支持单），CRUD、状态流转、看板拖拽、克隆与 promote 关联。
- **实体关联（自动 + 手动）**：升级/克隆自动建立追溯链；任意两个实体可手动关联，支持按标题或**实体编码**（如 `F-2` / `S-9`）跨类型搜索，双向可见、防重复、可解链（追溯链不可删）。
- **Release 发布周期管理**：按发布批次组织需求与任务，甘特视图（列表 ⇄ 甘特图切换）。
- **评论 / 工时 / 附件**：实体评论、TimeEntry 工时、MIME 白名单上传。
- **知识库**：空间 / 页面 / 模板 / 页面移动 / 导出 Markdown，富文本（含任务列表、表格）。
- **工作区成员与角色**：ADMIN / MEMBER / VIEWER，由 `WorkspaceRoleGuard` 守卫。
- **实时协作**：Socket.IO WebSocket 实时更新 · **国际化**：中文 / English（next-intl）。

### 产品发现层
- **客户反馈门户**：免登录公开页（`/feedback/:token`），外部客户直接提交反馈并投票；令牌限速 + 可选邮箱校验，提交标记 `portal` 便于审核。
- **投票**：Idea / Support / Feature 计票，内部登录用户与门户客户双通道，唯一约束防重复刷票。
- **主题聚合**：把多条反馈归并成主题、聚合票数总量，一键「提升为特性」创建 Feature 并写关联。
- **优先级评分（RICE / ICE / CUSTOM）**：工作区级可配置加权；**RICE 的 Reach 默认自动取该条反馈的投票数**，让"民主"直接驱动排序；未填评分时回退手动优先级。

### 测试闭环
- **TestCase / TestRun**：用例管理（步骤 JSON / 优先级 / 类型）、执行标记（PASS/FAIL/BLOCKED）、重跑覆盖。
- **失败一键建缺陷**：失败执行直接转 `Support[type=DEFECT]` 并回链（带 `severity` 严重度 + `rootCause` 根因）。
- **TestPlan + 用例库**：回归 / 验收 / 专项计划批次，批量拉入用例，通过率进度汇总；用例库支持**跨发布周期模板**。
- **手动走查页**：从计划派生走查批次，逐条用例连续走查（步骤 / 预期 → PASS/FAIL/BLOCKED + 备注 → 一键建缺陷 → 上一例/下一例 + 进度条）。
- **测试自动化集成**：导入 CI 的 JUnit XML 结果 → 自动匹配 / 创建用例 → 自动建执行记录 → 报告。
- **缺陷修复任务**：从 `Support[type=DEFECT]` 克隆的任务自动标记为 `Story[kind=DEFECT]`（红色「缺陷」徽标），技术债类任务标 `CHORE`（灰色「技术债」徽标）。

### 开放平台
- **MCP Server**：`POST /api/mcp`（JSON-RPC 2.0），提供 5 个工具——搜索实体、读取实体、搜索知识库、创建任务、更新状态；用工作区级 API Token + scope 鉴权，写操作全部留痕审计。
- **Webhook**：端点管理与事件订阅；单一 outbox 分发器把事件扇出给插件 / Git / Slack 订阅者（HMAC 签名 + 防重放 + 投递历史）。
- **Git 双向同步**：GitHub / GitLab / Gitee webhook 把 commit / PR 关联到实体；PR 合并自动完成关联任务；实体状态变化回写 PR 评论。
- **Slack 双向**：`/pinecone create|help` 命令创建任务；实体状态变更推送到默认频道（回调验签）。
- **通用 CI 结果回写**：`POST /ci/results` 双通道认证（HMAC 签名 / API Token），接收 JUnit 结果写 TestRun；支持 **GitHub / GitLab / Gitee** 入站事件。
- **API Token**：社区版即可创建 / 列表 / 吊销，支持 scope（`mcp` / `mcp:read` / `mcp:write` / `ci:write`）；明文只显示一次，库里只存 SHA-256。
- **结构化查询 DSL**：Cmd+K 输入 `is:open assignee:me overdue:true type:story`，或在 Ask 里用自然语言提问——共用同一执行层，带工作区与团队隔离。
- **CSV 导入**：RFC4180 解析 + 注入清洗 + 值映射 + 引用解析 + 行级错误报告。

### 企业集成与治理
- **SSO 双协议**：**OIDC**（授权码 + PKCE + 域名白名单 JIT 建号）· **SAML 2.0**（SP 发起 + ACS 断言验证 + SP 元数据导出），兼容 Entra ID / ADFS / Okta / Ping 等。
- **SCIM 2.0 用户与组预配**：IdP 自动同步用户/组，**组名→角色映射**（RBAC 落地），Bearer Token 鉴权。
- **审计管理面**：平台级系统管理员（`isSystemAdmin`）+ 设置页「系统管理」页签操作审计查询与 CSV 导出。
- **加密备份**：pg_dump → AES-256-GCM 加密 + 保留策略 + 解密工具。
- **软删除 + 回收站**：核心实体软删可恢复。
- **认证**：注册开放控制（open / whitelist / invite）、scrypt 密码哈希、JWT 双 Cookie、密码找回（SMTP）。

### 开源内核与版本（Open Core & Editions）

Pinecone 采用 **Open Core** 模式：本公开仓库包含**社区版**（全部核心实体、产品发现、测试闭环、CSV 导入、协作能力，以及企业功能的*开关*）。高级治理与企业集成能力通过 **Pinecone Enterprise**（闭源叠加层，单独授权）交付。

| 能力 | 社区版 | 企业版 |
|---|:---:|:---:|
| Idea / Feature / Story / Support / Release / Test / 工时 | ✅ | ✅ |
| 产品发现（投票、主题、反馈门户、RICE/ICE 评分） | ✅ | ✅ |
| CSV 导入导出（CSV / XLSX / PDF） | ✅ | ✅ |
| 知识库（Tiptap 协作） | ✅ | ✅ |
| API（JWT + API Token 作用域、webhook outbox、MCP Server、查询 DSL） | ✅ | ✅ |
| SSO（OIDC / SAML 2.0） | — | ✅ |
| SCIM 2.0 预配 | — | ✅ |
| 平台审计日志与管理面 | ✅ | ✅ |
| 加密备份（AES-256-GCM）与回收站 | — | ✅ |
| CI 结果回写（JUnit / GitHub·GitLab·Gitee 入站） | ✅ | ✅ |
| Git 与 Slack 双向同步 | ✅ | ✅ |
| 自动化规则引擎 | ✅（引擎） | ✅（规则管理 UI） |
| AI 能力（摘要 / 洞察 / 周报 / 子任务拆解 / 主题聚类 / 知识库问答 / 工作区 Ask / 预览确认式 Build，BYO 端点） | ✅ | ✅ |
| 企业授权（`PINE_LICENSE_KEY` 环境变量配置） | — | ✅ |

> 社区版以 `PINE_EDITION=community`（默认）运行：企业端点返回 `403`，企业功能入口不展示（直接访问 URL 会看到「该功能属于企业版」的说明页）。企业版需同时设置 `PINE_EDITION=enterprise` 与有效的 `PINE_LICENSE_KEY`，未授权时自动降级为社区版。

### 隐私与联网行为

Pinecone 主动发起的出站请求只有一条：更新检查，即 `GET` 一个**公开**的 `version.json` 清单（镜像列表见 `.env.example`）。不上传实例标识、不上传用量、不上传许可密钥、不上传任何实体内容。想彻底关闭就设 `DISABLE_UPDATE_CHECK=true`；想从自己的网络提供就改 `UPDATE_MANIFEST_URL`。

### 智能化与体验
- **AI 能力（工作区级 BYO 配置）**：在「设置 → AI 服务」为每个工作区填自己的 OpenAI 兼容端点 + 模型 + API Key（Key 加密存储、只回掩码），支持 DeepSeek / Kimi / 智谱 / OpenAI / 企业网关 / 本地 Ollama。能力包括：工作区与发布摘要、自动洞察、自动周报、子任务 AI 拆解、反馈主题聚类、知识库问答、**工作区 Ask**（实体 + 知识库混合召回、带引用，支持自然语言结构化查询）与 **AI Build**（LLM 生成操作计划 → 预览 → 确认 → 一次性签名凭据执行）。**未配置时全部优雅降级**（模板摘要 / 规则结果 / 检索结果），不报错。
- **PWA 离线**：Service Worker 预缓存 + 离线回退，可安装到桌面 / 手机。
- **可拖拽甘特**：发布计划视图内拖拽条形调整起止、拖边缘拉伸、拖菱形改里程碑日期。
- **公开发布分享（NARRATIVE）**：发布周期可生成分享令牌，对外展示**叙事化路线图**（按状态分组 + 里程碑 + 多发布聚合），支持品牌化标题/配色；投票人状态变更会收到站内/邮件通知。

---

## 技术栈

| 层 | 技术 |
|---|---|
| Monorepo | pnpm + Turborepo |
| 后端 | NestJS 11 · Prisma 7 · PostgreSQL 18 · Redis · Socket.IO · JWT 双 Cookie（scrypt 密码哈希） |
| 前端 | Next.js 16（App Router）· Tailwind CSS 4 · next-intl · TanStack React Query · Zustand · dnd-kit |
| 开放平台 | Webhook（HMAC + outbox + 内置投递循环）· CSV 解析 · SSO（OIDC PKCE + SAML 2.0）· SCIM 2.0 |
| 智能化 | OpenAI 兼容 LLM（BYO Key）· PWA（Service Worker）· SVG 甘特（零依赖） |
| 部署 | **Windows 便携包**（内置 Node，需 PostgreSQL 15+，当前唯一官方发布物）· Docker Compose 自建（postgres 18.4 + redis 7 + backend + frontend，可选） |

---

## 架构

```
┌─────────────────────────────────────────────────────────┐
│                  Next.js 前端 (App Router)               │
│  (dashboard) 业务页面+概览 │ (auth) 登录注册 │ (kb) 知识库 │
└────────────────────────┬────────────────────────────────┘
                         │ HTTP(S) / JSON (axios, Bearer JWT + httpOnly cookie)
┌────────────────────────▼────────────────────────────────┐
│                    NestJS 后端 (REST API)                │
│  Auth(+Mail) / Workspaces / Ideas / Supports / Features /│
│  Stories / Releases / TimeTracking / KnowledgeBase /     │
│  Dashboard / Comments / Activities / Relations / Uploads │
│  TestCases / TestPlans / TestAutomation / Webhooks /     │
│  Imports / Sso(SAML) / Scim / Audit / Trash / Ai /       │
│  FeedbackPortal / Votes / Themes / Scores / Ci           │
└────────────────────────┬────────────────────────────────┘
                         │ Prisma ORM
┌────────────────────────▼────────────────────────────────┐
│                 PostgreSQL 数据库 (Prisma Schema)        │
└─────────────────────────────────────────────────────────┘
```

- **认证模型**：JWT 认证（`JwtAuthGuard`）+ 工作区角色授权（`WorkspaceRoleGuard`，等级 `VIEWER < MEMBER < ADMIN`）。访问/刷新令牌通过 **httpOnly Cookie** 传输（XSS 安全）。
- **实时**：Socket.IO 网关已加固——JWT 校验 + active 复查 + 每用户连接上限 + 工作区成员 join 校验。
- **实体编号**：`{工作区SLUG大写}-{前缀}-{序号}`，前缀 `I`=需求、`F`=特性、`T`=任务、`S`=支持；基于 `entity_counters` 表的**原子 UPSERT** 生成，并发无竞态。
- **CI**：GitHub Actions（`.github/workflows/ci.yml`）依次执行 gitleaks → pnpm audit → 空库 `prisma migrate deploy` 回归门禁 → typecheck → unit → e2e 关键旅程 → 双端 build。

---

## 快速开始

### 1. Windows 便携版部署（推荐）

**当前唯一官方发布物**：`pinecone-ce-portable-<version>-win-x64.zip`（企业版为 `pinecone-ee-portable-<version>-win-x64.zip`）。解压即用——**内置 Node 运行时与 Caddy，不需要 Docker、不需要装 Node、不需要 Redis**，开箱即以 HTTPS 提供服务，只需要一台能连上 PostgreSQL 的 Windows 机器。本地构建的包名可能带日期（`...-<version>-<YYYYMMDD>-win-x64.zip`），内容与 CI 产物一致。包的获取：GitHub **Releases** 页（推送 `v*` tag 由 `.github/workflows/release-portable.yml` 自动构建，产物含 zip、`version.json` 与 `SHA256SUMS.txt`）或随交付提供；需要本地构建时执行 `node scripts/pack-portable.js`。

#### 环境要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows 10 / 11 x64 |
| 数据库 | PostgreSQL 15 或更高（本机或可达网络），初始化时需要超级用户密码 |
| 其他 | 无。不需要 Docker / Node / Redis / 安装 Caddy / 编译工具链（Node 与 Caddy 均已内置） |

#### 部署步骤

1. 解压 zip 到目标目录（路径建议不含中文与空格，保持包内目录结构）。
2. 双击 **`setup-db.bat`**（每台机器只需一次）：按提示输入 PostgreSQL 超级用户的用户名与密码 → 脚本创建角色、数据库与全部数据表，并把 `DATABASE_URL` 与两个数据库密码写进 `.env`。
3. 双击 **`start.bat`**：首次运行会为**本实例**生成一张自签证书（`certs/`），随后在后台启动后端（3000）、前端（6174）与 Caddy HTTPS 代理（6173），等待就绪后自动打开 **<https://localhost:6173>**。Caddy 会把本地根证书自动装入当前用户的 Windows 信任库；若浏览器仍提示证书警告，把浏览器完全关闭后重开一次即可。
4. **注册第一个账号**——`FIRST_USER_BECOMES_ADMIN=true` 时，首个注册用户自动成为平台管理员。注册完成后把该值改为 `false` 并重启，避免后续注册者继承管理员权限；后续管理员邮箱写进 `REGISTRATION_ADMIN_EMAILS`（**必须单行、英文逗号分隔**）。
5. **收紧注册（生产建议）**：把 `REGISTRATION_MODE` 从 `open` 改成 `whitelist`（仅白名单邮箱可注册）或 `invite`（需邀请码）。没有 `closed` 这个值——`whitelist` + 空白名单即等于谁都不能注册。改 `.env` 后必须重启后端。

#### 目录、端口与配置

| 路径 / 端口 | 说明 |
|---|---|
| `.env` | **唯一配置入口**，改完重启生效 |
| `db/schema.sql` | 不用 `setup-db.bat` 手工建库时使用的建表脚本 |
| `uploads/` | 上传的附件（备份时一并带走） |
| `data/kb-collab/` | 知识库协同落盘数据 |
| `certs/pinecone.crt` · `certs/pinecone.key` | 每实例首次启动时生成的自签证书（仅供内部回环使用） |
| `logs/backend.log` · `logs/frontend.log` · `logs/caddy.log` | 排错第一现场 |
| `6173` | **Web 界面 + API，HTTPS**——Caddy，唯一对外端口 |
| `6174` | 前端进程，明文 HTTP，仅回环（`FRONTEND_PORT`、`FRONTEND_BIND_HOST`） |
| `3000` | 后端 API，仅回环（`/api`、`/api/docs`）；`BACKEND_PORT`、`BACKEND_BIND_HOST` |
| `3002` | 知识库协作（wss），仅回环；`KB_COLLAB_PORT` |

#### 升级、停止与离线

- **停止**：双击 `stop.bat`（或直接关掉三个最小化窗口）。
- **升级**：先 `stop.bat` → 用新包覆盖程序文件，**保留 `.env`、`uploads/`、`data/`** → 再 `start.bat`。
- **联网行为**：启动时 `GET` 一次公开的 `version.json` 做更新检查，不上传任何数据；`DISABLE_UPDATE_CHECK=true` 可关闭，`UPDATE_MANIFEST_URL` 可指向自建镜像。
- **HTTPS**：无需额外配置。Caddy 监听 `6173` 并携带本地受信任证书，通过回环代理到前后端；其余端口一律只绑 `127.0.0.1`。若要用公网可信任证书（真实域名、无浏览器警告），把 Caddy 站点地址改成你的域名，并用 `tls <cert> <key>` 取代 `tls internal`；或按下一节方式在前置 Nginx 终结 TLS。
- **局域网访问**：其他机器用 `https://<本机IP>:6173`。因为随包证书只覆盖 `localhost`，除非换成含对应 IP/域名的证书，否则会看到一次性的浏览器警告。

#### 常见问题

| 现象 | 原因与处理 |
|---|---|
| `start.bat` 提示 `.env` 仍含 `CHANGE_ME` | 还没跑 `setup-db.bat`，或没改数据库密码 |
| 后端日志报 `table ... does not exist` | 数据库未初始化：先跑 `setup-db.bat` |
| 页面能打开但接口全 401 / 500 | 3000 端口被占用，或 `DATABASE_URL` 指向了错误的库 |
| 浏览器提示证书警告 | Caddy 本地根证书尚未被信任——重启浏览器；也可手动导入 `certs/pinecone.crt` |
| 实时通知 / 知识库协作一直连不上 | 6173 已放行，但 `/socket.io/*` 必须能到达后端——不要改动 `Caddyfile` 的路由 |
| 局域网打不开 | 检查 Windows 防火墙是否放行 6173（只需放行这一个端口） |

### 2. Docker Compose 自建部署（可选）

> 仓库保留 Dockerfile 与 compose，供 Linux 服务器自托管或二次开发使用。**官方不发布 Docker 镜像包**，需要自行构建；若目标环境是 Windows 且不希望自建，请用第 1 节的便携版。气隙环境可用 `scripts/release-images.sh <version> ce|ee` 自行导出镜像 tar + 单文件发布 zip（构建机需能拉取基础镜像）。

```bash
# 准备环境变量（生产模板在 docker/ 下）
cp docker/.env.prod.example .env.prod
# 编辑 .env.prod，至少设置：
#   DB_PASSWORD / APP_DB_PASSWORD / JWT_ACCESS_SECRET / JWT_REFRESH_SECRET

# 构建并启动全栈（postgres + redis + backend + frontend）
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# 查看状态（期望 4 个服务全部 Up，postgres/redis healthy）
docker compose -f docker-compose.prod.yml --env-file .env.prod ps

# 后端健康检查
curl http://localhost:3000/api/health
```

- 前端：<http://localhost:6173>（可配置 `FRONTEND_PORT`）
- 后端 API：<http://localhost:3000/api>（可配置 `BACKEND_PORT`）
- ⚠️ 首次启动 postgres 容器执行 init 脚本（建角色、建库），表结构由 `prisma migrate deploy` 应用。

#### HTTPS（生产必读）

生产环境应**始终启用 TLS**。两种方式：

**方式 A：Nginx 反向代理终结 TLS（推荐）**

前端/后端容器仍以 HTTP 服务，由 Nginx 对外提供 `https://`：

```nginx
server {
    listen 443 ssl;
    server_name pinecone.example.com;
    ssl_certificate     /etc/letsencrypt/live/pinecone.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pinecone.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:6173;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
}
server { listen 80; server_name pinecone.example.com; return 301 https://$host$request_uri; }
```

访问：前端 `https://pinecone.example.com/`，API `https://pinecone.example.com/api`。

**方式 B：后端原生 HTTPS（无反代时直连）**

```bash
HTTPS_ENABLED=true
HTTPS_CERT_PATH=/path/fullchain.pem
HTTPS_KEY_PATH=/path/privkey.pem
COOKIE_SECURE=true     # 必须与 https 同步开启
```

> **⚠️ 启用 HTTPS 后三处必须一致**：(1) 前端 `NEXT_PUBLIC_API_URL=https://<域名>/api`；(2) 后端 `COOKIE_SECURE=true`；(3) `SSO_REDIRECT_BASE_URL` 使用 https 域名。任一处不一致会导致登录 / SSO / WebSocket 失败。

### 3. 本地开发（从源码）

要求：Node.js ≥ 22.12（含 corepack）、pnpm 11（锁 `pnpm@11.10.0`）、PostgreSQL 18、Redis 7。

```bash
# 启用并固定 pnpm 版本
corepack enable
corepack prepare pnpm@11.10.0 --activate

# 安装依赖（严格按 lockfile）
pnpm install --frozen-lockfile

# 配置环境变量（数据库 / JWT / Redis）
cp .env.example .env

# 启动前后端开发服务
pnpm dev
# backend:  http://localhost:3000  (NestJS watch)
# frontend: http://localhost:6173  (Next.js dev)
```

---

## 环境变量

关键变量（完整见 `.env.example` / `docker/.env.prod.example`；**便携版的 `.env` 由 `setup-db.bat` 自动生成**，模板为包内 `.env.example`）：

| 变量 | 必填 | 说明 |
|---|---|---|
| `PINE_EDITION` | 否 | `community`（默认）\| `enterprise` —— 社区版隐藏企业功能 + API 403 |
| `DATABASE_URL` | 是 | PostgreSQL 连接（migrate 用 admin；运行时用 `pinecone_app`） |
| `APP_DB_PASSWORD` | 是 | 最小权限 `pinecone_app`（DML）用户密码 |
| `JWT_ACCESS_SECRET` | 是 | ≥32 字符随机；过弱后端拒绝启动 |
| `JWT_REFRESH_SECRET` | 是 | ≥32 字符随机 |
| `FIELD_ENCRYPTION_SECRET` | 建议 | 可逆密文（SSO clientSecret / webhook secret）独立 AES-256-GCM 密钥 |
| `REDIS_URL` | 否 | 多实例共享状态（API Token 限流计数、WS 连接数）。未配置时自动回退内存实现，**单机便携版留空即可** |
| `FRONTEND_URL` | 生产是 | 真实前端源（CORS + WebSocket 白名单） |
| `API_URL` / `WS_URL` | 生产是 | 公网 API / WebSocket 基址 |
| `COOKIE_SECURE` | 生产 | HTTPS 反代时设 `true` |
| `REGISTRATION_MODE` | 生产 | `open` \| `whitelist` \| `invite`（未设默认 fail-closed=whitelist） |
| `REGISTRATION_ADMIN_EMAILS` | 生产 | 逗号分隔管理员邮箱（管理白名单/邀请码/用户） |
| `EMAIL_*` | 否 | SMTP（密码重置 / to-do 通知） |
| `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` | 否 | BYO LLM（OpenAI 兼容） |

> 生成强密钥：`node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

---

## 目录结构

```
pinecone/
├── apps/
│   ├── backend/            # NestJS 11 API（Prisma + Socket.IO）
│   │   └── src/modules/    # auth / webhooks / imports / sso / audit /
│   │                       # trash / ai / test-automation / test-plans /
│   │                       # feedback-portal / votes / themes / scores / ci ...
│   └── frontend/           # Next.js 16（App Router + Tailwind 4）
│       └── src/app/        # 页面：实体管理 / 测试闭环 / 知识库 / 发布计划（含甘特）...
├── docker/
│   ├── backend.Dockerfile
│   ├── frontend.Dockerfile
│   ├── .env.prod.example
│   └── postgres/           # init SQL（建角色/用户，不建表）
├── deliverables/           # 交付文档（用户手册 / SSO 指南 / 设计文档 / 部署 / 报告）
├── scripts/                # 工具脚本（发布打包 / 备份 / 解密 / 验证）
│   ├── pack-portable.js    # 构建 Windows 便携包 -> dist/portable/*.zip
│   ├── smoke-portable.js   # 便携包冒烟（用包内 node 启动并健康检查）
│   └── release-images.sh   # 自建 Docker 镜像离线包（可选）
├── dist/                   # 构建产物（gitignored）：portable/*.zip、version.json
├── docker-compose.prod.yml # 生产全栈（自建）
├── docker-compose.yml      # 本地开发基础设施（postgres + redis）
├── pnpm-workspace.yaml
├── turbo.json
└── package.json
```

---

## 常用命令

```bash
# 根（turbo 编排）
pnpm dev          # 前后端 watch 启动
pnpm build        # 双端构建
pnpm lint         # 双端 lint
pnpm typecheck    # 双端类型检查（依赖 build）
pnpm clean        # 清理 dist/.next

# 后端（apps/backend）
pnpm --filter backend dev        # nest start --watch
pnpm --filter backend build      # nest build -> dist/
pnpm --filter backend lint
pnpm --filter backend typecheck  # tsc --noEmit
pnpm --filter backend test       # jest unit
pnpm --filter backend test:e2e   # jest e2e（关键旅程）
pnpm --filter backend exec prisma generate
pnpm --filter backend exec prisma migrate deploy

# 前端（apps/frontend）
pnpm --filter frontend dev       # next dev（端口 6173）
pnpm --filter frontend build     # next build
pnpm --filter frontend lint
pnpm --filter frontend typecheck # tsc --noEmit

# 发布打包
node scripts/pack-portable.js                  # Windows 便携包（含内置 Node）-> dist/portable/*.zip
node scripts/smoke-portable.js                 # 便携包冒烟：用包内 node 起服务并探活
scripts/release-images.sh <version> ce         # 可选：自建 Docker 镜像离线包（Linux / 气隙环境）
```

---

## 测试与 CI

- **单元测试**：Jest（`*.spec.ts`）。除 e2e 外覆盖率仍偏稀疏，欢迎贡献。
- **E2E（关键旅程）**：`apps/backend/test/key-journeys.e2e-spec.ts` 覆盖注册登录 / 工作区 / 4 实体 CRUD / reparent 防环 / 工时 / 审计，**10/10 全绿**。运行：
  ```bash
  DATABASE_URL=<e2e-db> REGISTRATION_MODE=open REGISTRATION_ADMIN_EMAILS=e2e-admin@test.local \
    node node_modules/jest/bin/jest.js --config test/jest-e2e.json --runInBand
  ```
  e2e 库建议每次重建（drop + create + `prisma migrate deploy`）。
- **CI 门禁**（`.github/workflows/ci.yml`）：gitleaks 密钥扫描 → `pnpm audit` → 空库 `prisma migrate deploy` 回归 → 前后端 typecheck → unit → e2e 关键旅程 → 双端 build。`.gitleaks.toml` 白名单防止测试 fixture 误报。

---

## 文档索引

| 文档 | 说明 |
|---|---|
| [部署说明（英文）](deliverables/deployment-pinecone-EN.md) | 三选一：Windows 便携包 / Docker Compose 自建 / 源码 |
| [部署说明（中文）](deliverables/deployment-pinecone-CN.md) | 三选一：Windows 便携包 / Docker Compose 自建 / 源码 |
| 便携版使用说明（随包） | 解压后的 `README_zh_cn.txt` / `README.txt`，含建库、启动、首个管理员、升级与排错 |
| [企业 SSO 对接指南](deliverables/sso-enterprise-guide-1.0.0.md) | OIDC / SAML / SCIM IdP 配置速查 |
| [用户手册 1.1（源文件）](deliverables/docs/user-manual-1.1/README.md) | 18 章中文操作手册，仓库内维护并同步到产品知识库 |
| [USER-GUIDE.md](docs/USER-GUIDE.md) | 单文件离线手册 |


---

## 许可证

Pinecone 采用 **AGPL-3.0 社区版 + 商业授权** 双许可模式：

- **社区版**：源码仓库遵循 [GNU Affero General Public License v3.0](LICENSE)。您可以自由使用、修改与分发，但修改后对外提供网络服务时须开源对应修改（AGPL §13）。
- **商业授权**：面向企业客户镜像部署场景，可联系作者获取商业授权（不受 copyleft 限制，可闭源集成）。

Copyright © 2026 fanxs2026
