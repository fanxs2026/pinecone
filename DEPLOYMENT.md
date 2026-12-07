# Pinecone 部署文档

## Architecture

便携包形态（浏览器只接触 6173，其余端口全部绑定 127.0.0.1）：

```
Browser ──HTTPS:6173──▶ Caddy（TLS 终结，唯一对外端口）
                          ├─ /api/*        → Backend   NestJS     127.0.0.1:3000
                          ├─ /socket.io/*  → Backend   Socket.IO  127.0.0.1:3000
                          ├─ /kb-collab/*  → KB collab (wss)      127.0.0.1:3002
                          └─ 其余           → Frontend  Next.js    127.0.0.1:6174
                                             Backend ──▶ PostgreSQL 127.0.0.1:5432
```

> Docker / 源码运行形态下没有内置 Caddy，由前置反向代理（Nginx 等）终结 TLS，
> 此时前端对外端口仍是 6173、后端 3000，见后文「HTTPS / 反向代理」章节。

## 部署方式选择

| 方式 | 适用场景 | 依赖 | 产物 |
|---|---|---|---|
| **Windows 便携包（推荐）** | 客户现场、Windows 单机或小团队 | Windows 10/11 x64 + PostgreSQL 15+ | `pinecone-{ce,ee}-portable-<version>[-<YYYYMMDD>]-win-x64.zip`（内置 Node 与 Caddy） |
| Docker Compose（自建） | Linux 服务器、已有容器平台 | Docker + Docker Compose | 自行 `--build`；气隙环境用 `scripts/release-images.sh` 导出 |
| 源码运行 | 开发与排障 | Node 22 + pnpm + PostgreSQL（Redis 可选） | 仓库源码 |

> 官方**只发布 Windows 便携包**；Docker 镜像与离线 tar 属于自建产物，仓库提供脚本但不提供成品。

## 便携版部署（Windows，推荐）

适用于客户现场没有 Docker、也不希望装 Node 的环境。包内自带 `node\node.exe`、`bin\caddy.exe` 与前端 standalone 产物，开箱即以 HTTPS 提供服务。

### 1. 环境要求

- Windows 10 / 11 x64
- PostgreSQL 15 或更高（本机或可达网络），需要一次超级用户密码用于初始化
- 无需 Docker / Node / Redis，也无需另外安装 Caddy（包内自带）

### 2. 首次部署

```bat
:: 1) 解压后双击（每台机器一次），输入 postgres 超级用户，创建角色/库/全部表并写 .env
setup-db.bat

:: 2) 首次运行生成本实例自签证书，再启动 后端(3000) + 前端(6174) + Caddy(6173)
::    浏览器自动打开 https://localhost:6173
start.bat
```

- 首个注册账号在 `FIRST_USER_BECOMES_ADMIN=true` 时自动成为平台管理员；注册完改回 `false` 并重启。
- 后续管理员写入 `REGISTRATION_ADMIN_EMAILS`（单行、英文逗号分隔）。
- 注册模式：`REGISTRATION_MODE=open|whitelist|invite`（没有 `closed`；`whitelist` + 空白名单即无人可注册）。

### 3. 目录与端口

| 路径 / 端口 | 说明 |
|---|---|
| `.env` | 唯一配置入口，改完重启生效 |
| `db/schema.sql` + `db/patches/` | 全新库建表脚本 + 已部署实例的增量补丁 |
| `uploads/` / `data/kb-collab/` | 附件 / 知识库协同数据（备份必带） |
| `certs/pinecone.crt` / `certs/pinecone.key` | 每实例首次启动生成的自签证书（仅供回环上游使用） |
| `logs/backend.log` / `logs/frontend.log` / `logs/caddy.log` | 排错入口 |
| 6173 | **Web + API，HTTPS**——Caddy，唯一对外端口；局域网 `https://<本机IP>:6173`（证书不含该 IP 时会有一次性警告） |
| 6174 | 前端进程，明文 HTTP，仅回环（`FRONTEND_PORT`、`FRONTEND_BIND_HOST`） |
| 3000 | API（`/api`、`/api/docs`），仅回环（`BACKEND_PORT`、`BACKEND_BIND_HOST`） |
| 3002 | 知识库协作 wss，仅回环（`KB_COLLAB_PORT`） |

### 4. 升级与停止

```bat
stop.bat                     :: 停止
:: 用新包覆盖程序文件，保留 .env / uploads/ / data/ 后：
node bin\patch-db.js --check   :: 探测数据库缺什么（不改库）
node bin\patch-db.js           :: 按顺序执行 db\patches\*.sql
start.bat
```

> 完整操作说明（含首个管理员、更新检查、排错）见包内 `README_zh_cn.txt`，或仓库 README「1. Windows 便携版部署」。

## 自建部署：Docker Compose（可选）

> 仓库保留 Dockerfile 与 compose 方便 Linux 自托管；**官方不发布镜像包**，需自行构建。数据库表**不会**由容器自动创建（运行时镜像不含 prisma CLI），必须由外部执行 `prisma migrate deploy`，见下节第 3 步。

### 1. Configure environment

```bash
cp docker/.env.prod.example .env
# Edit .env with your passwords and secrets
```

**Required secrets checklist** (production refuses to start / silently fails without these):

| Variable | Required | Notes |
|---|---|---|
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | yes | Random 96-hex strings |
| `DATABASE_URL` | yes | Includes DB password |
| **`FIELD_ENCRYPTION_SECRET`** | **yes** | Derives the AES-256-GCM key for **reversibly-encrypted fields** (SMTP password, workspace AI API keys). Without it, saving those settings fails in production. Must be **separate** from JWT secrets. |
| `PINE_EDITION` | yes | `community` (default) or `enterprise` |

Generate one: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

> If you already have encrypted rows (SMTP password / AI keys) from an earlier deploy and now add `FIELD_ENCRYPTION_SECRET`, those old values were encrypted with the JWT-derived key and will no longer decrypt — simply re-enter them in Settings.

### 2. Start all services

```bash
docker compose -f docker-compose.prod.yml --env-file .env up -d
```

### 3. Database schema

**Fresh deploy** — after the postgres container is healthy (it only creates
roles via `01-init.sh`; tables are NOT created by init since 2026-08-21), run
migrations with the DDL user `pinecone_admin` from your local machine or CI:

```bash
cd apps/backend
DATABASE_URL="postgresql://pinecone_admin:<password>@host:5432/pinecone" npx prisma migrate deploy
```

The backend container does **no DDL** at runtime (runtime image has no prisma CLI),
and the legacy `docker/postgres/init/02-schema.sql` snapshot was removed — it was
out of sync (missing 37 tables) and drifted from the migration chain.

**Upgrade an existing database** — run the same command above (use the DDL user
`pinecone_admin`).

### 4. Access the application

- Frontend: https://localhost:6173
- API: http://localhost:3000/api
- Swagger Docs: http://localhost:3000/api/docs

## TLS / HTTPS（生产必备）

> **Windows 便携包无需本节**：包内已含 Caddy，`start.bat` 即提供 `https://localhost:6173`，
> 证书按实例自动生成（`certs/`）。以下内容适用于 **Docker / 源码运行** 形态。

### 推荐拓扑：单域名 + 反代路径分流

```
https://pm.example.com/              → 前端 Next.js (:6173)
https://pm.example.com/api/          → 后端 NestJS (:3000)
https://pm.example.com/uploads/      → 后端静态资源
https://pm.example.com/socket.io/    → Socket.IO engine 握手（必须转发 Upgrade）
https://pm.example.com/kb-collab/    → 知识库协作 wss (:3002，需转发 Upgrade)
```

> ⚠️ **`/ws` 不是 HTTP 路径**。Socket.IO 客户端把 `io('/ws')` 里的 `/ws` 当作
> **namespace**，真正的 engine.io 握手永远发生在默认的 **`/socket.io/`** 上。
> 反代只配 `/ws` 会导致实时通知与知识库协作静默失效（表现为页面正常、但永远收不到推送）。

TLS 在反代（Nginx / Caddy / 云负载均衡）终结，应用层保持 HTTP：

| 变量 | 值 | 说明 |
|---|---|---|
| `HTTPS_ENABLED` | `false` | 反代后面跑 HTTP |
| `TRUST_PROXY` | `1` | 读 `X-Forwarded-Proto` 还原原始协议 |
| `COOKIE_SECURE` | `true` | 公网必须；cookie 仅在 https 下发送 |
| `FRONTEND_URL` / `API_URL` / `WS_URL` | `https://pm.example.com` | 同域时前端可用相对路径 `/api` |

**为什么坚持单域名**：前端与 API 同源 → 只需一张证书、无需 CORS 白名单、`SameSite` / `Secure`
cookie 不跨源，直接消掉一整类「页面能开、接口请求被拦」的故障。

### 证书部署检查清单

| # | 检查项 | 合格标准 | 常见错法 |
|---|---|---|---|
| 1 | 签发方 | 公共 CA（Let's Encrypt / DigiCert / 云厂商 DV） | 用自签证书却不给客户端导入根证书 |
| 2 | 域名匹配 | 证书 SAN 含用户地址栏的**确切域名** | 证书签给域名，用户却用 IP 访问（公共 CA 不签内网 IP） |
| 3 | 证书链完整 | 部署 **fullchain**（站点证书 + 中间证书） | 只传站点证书 → 桌面正常、Android / 部分客户端报错 |
| 4 | 有效期与续期 | Let's Encrypt 90 天，自动续期 + 到期告警 | 忘记续期 → 到期当天全站不可用 |
| 5 | 私钥权限 | `600`，不进版本库（`certs/` 已 gitignore） | 私钥随镜像 / 压缩包分发 |
| 6 | 唯一入口 | 前端与 API 同域，只暴露一个 443 | 前端 443、API 3443 → 两张证书、两处信任 |
| 7 | 客户端时间 | 与 NTP 同步 | 时间偏差越过 notBefore → 提示「证书尚未生效」 |

### 部署后自检（三条命令）

```bash
# 1) 页面与 API 都通
curl -sI https://pm.example.com/ | head -1
curl -s  https://pm.example.com/api/health          # 期望 {"status":"ok",...}

# 2) 证书主体与有效期
openssl s_client -connect pm.example.com:443 -servername pm.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -subject -dates

# 3) 证书链是否完整（期望 ≥2：站点证书 + 中间证书）
openssl s_client -connect pm.example.com:443 -servername pm.example.com -showcerts </dev/null 2>/dev/null \
  | grep -c "BEGIN CERTIFICATE"
```

### 本地开发：一条命令生成受信证书

```bash
pnpm cert:dev            # 等价于 node scripts/dev-cert.js
```

- 有 `mkcert` → 走 mkcert（`-install` + 签发）
- 没有 `mkcert` → 用本机 openssl 自建**本地根 CA**，并自动装进系统受信任根
  （网络受限、装不了 mkcert 时同样可用，2026-11-28 实测）
- 产物固定为 `certs/pinecone.crt` + `certs/pinecone.key`，`.env` 与前端 dev 脚本**都无需改动**
- 覆盖主机：`localhost` / `127.0.0.1` / `::1`
- 其他开关：`--no-trust`（只签发不碰信任库，CI 用）、`--clean`（打印卸载 CA 的命令）

> ⚠️ 换证书后必须**完全退出浏览器再打开**。浏览器会在进程内缓存「该证书不可信」的判断，
> 只关标签页不会刷新 —— 否则会出现「命令行 curl 正常、浏览器仍报无法连接」的假故障。

## 故障速查

### 登录时提示「无法连接服务器」

先做一件事：**让用户在浏览器地址栏直接打开 `https://<域名>/api/health`**，结果直接指向病因。

| 打开结果 | 判定 | 处理 |
|---|---|---|
| 弹出「您的连接不是私密连接」 | API 证书未被信任 | 换受信证书；内网自签需向所有客户端分发 CA |
| 返回 `{"status":"ok",...}` | 证书 OK，问题在别处 | 查反代路由、CORS（`FRONTEND_URL` 是否含真实 origin）、出口网络策略 |
| 502 / 504 | 反代连不到后端 | 查后端进程与 upstream 地址 / 端口 |

### 其他常见登录异常

| 现象 | 判定 | 处理 |
|---|---|---|
| 提示「登录失败，请检查邮箱和密码」 | 凭据真的不符 | 核对密码；注意浏览器密码管理器可能填充**旧密码** |
| 表单看着已填，提交却报字段校验错误 | 密码管理器自动填充未触发 `onChange`，受控表单 state 仍为空 | 已在登录页修复（提交时用 ref 读 DOM 实际值）；仍有问题先硬刷新页面 |
| 登录返回 201，下一个请求 401 | 纯 HTTP 下 `Secure` cookie 被浏览器丢弃 | 必须 https；临时调试可 `COOKIE_SECURE=false`，但用局域网 IP 访问仍会掉线 |
| 只有部分设备报证书错误 | 证书链不全 | 部署 fullchain |
| 某天所有 https 突然失效 | 证书过期 | 续期并检查自动续期任务 |

> 排查顺序：**先证明证书（`/api/health`）→ 再证明后端（日志）→ 最后才怀疑账号密码**。
> 旧版本前端曾把「网络错误」和「密码错误」合并成同一句提示，导致排查方向被带偏
> （v1.0.x 已拆分为「无法连接服务器 / 请填写必填项 / 邮箱或密码错误」三种文案）。

## Local Development

### 1. Install dependencies

```bash
pnpm install
```

### 2. Start database

```bash
# Option A: Docker
docker compose up -d postgres redis

# Option B: Local PostgreSQL (if already running)
# Ensure PostgreSQL 18.4 is running on port 5432
```

### 3. Run migrations

```bash
pnpm --filter backend exec prisma migrate dev
```

### 4. Start dev servers

```bash
# Terminal 1: Backend
pnpm --filter backend dev

# Terminal 2: Frontend
pnpm --filter frontend dev
```

Backend runs on http://localhost:3000, frontend on https://localhost:6173.

## Environment Variables

### Backend

| Variable | Description | Default |
|---|---|---|
| `PORT` | API port | `3000` |
| `DATABASE_URL` | PostgreSQL connection string | `postgresql://pinecone_app:@localhost:5432/pinecone` |
| `JWT_SECRET` | JWT signing secret | (required) |
| `JWT_REFRESH_SECRET` | JWT refresh token secret | (required) |
| `FRONTEND_URL` | Frontend URL for CORS | `https://localhost:6173` |

### Frontend

| Variable | Description | Default |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | Backend API URL | `http://localhost:3000/api` |
| `NEXT_PUBLIC_WS_URL` | WebSocket URL | `http://localhost:3000/ws` |

## Project Structure

```
Pinecone/
├── apps/
│   ├── backend/          # NestJS 11 API
│   │   ├── prisma/       # Schema + migrations
│   │   └── src/
│   │       ├── modules/  # Feature modules
│   │       └── common/   # Shared guards, decorators
│   └── frontend/         # Next.js 16 app
│       └── src/
│           ├── app/      # Routes + pages
│           ├── components/ # UI + layout components
│           └── lib/      # API client, utilities
├── docker/               # Dockerfiles + config
└── docker-compose*.yml   # Compose files
```

## API Endpoints

| Prefix | Module | Description |
|---|---|---|
| `/api/auth` | Auth | Register, login, refresh, me |
| `/api/workspaces` | Workspaces | CRUD + member management |
| `/api/workspaces/:wsId/ideas` | Ideas | Requirement ideas CRUD |
| `/api/workspaces/:wsId/releases` | Releases | Release lifecycle management |
| `/api/workspaces/:wsId/features` | Features | Feature planning with sort |
| `/api/workspaces/:wsId/stories` | Stories | Story CRUD with workspace scope |
| `/api/workspaces/:wsId/workflows` | Workflows | Status workflow engine |
| `/api/workspaces/:wsId/time-entries` | Time Tracking | Time logging per story |
| `/socket.io` | Realtime | Socket.IO engine 握手——**反代必须转发的真实路径** |
| `/ws` | Realtime | Socket.IO namespace（应用层标识，不是 HTTP 路径，反代无需单独配置） |

## 结构一致性校验（三条链路必须收敛）

同一个产品有三条建库/发布路径，任何一条偏离 `apps/backend/prisma/schema.prisma`，运行期都会
表现成 `P2022 column ... does not exist` → 前端统一提示 internal server error，且报错点离
「建库」很远（2026-11-26 实测：便携版缺 `supports.due_date`，新建支持请求 500）。

| 链路 | 建库方式 | 校验命令 |
|---|---|---|
| 开发环境 | 本地 PG，手工补丁 | `node scripts/verify-db-schema.js` |
| Docker / CI | `prisma migrate deploy` | `node scripts/verify-migrate-fresh-db.js` |
| Windows 便携包 | `db/schema.sql` 快照 + 增量区 | `node scripts/verify-portable-fresh-db.js` |

前三者最终都会落到同一个比对器 `verify-db-schema.js`（表/列/类型/可空/索引/唯一/外键/枚举）。
文件级还有一道更快的门禁 `verify-portable-schema.js`，已接入 CI 与 `scripts/verify.bat`。

### 已部署实例怎么升级（不丢数据）

`db/schema.sql` 只对「全新库」生效。已经跑过 `setup-db.bat` 的实例，靠增量补丁追平：

```bash
node bin\patch-db.js --check    # 只探测缺什么，不改库
node bin\patch-db.js            # 按文件名顺序执行 db/patches/*.sql
# 然后重启后端服务
```

在仓库里可以直接用：`node scripts/apply-db-patches.js`（可加 `--url=` 指向任意库）。

### 打便携包的前置门禁

`pack-portable.js` 现在会在拷贝前做三件事，任何一条不过直接失败：

1. **产物新鲜度**：`dist/main.js` 必须晚于 `apps/backend/src`，`.next/BUILD_ID` 必须晚于
   `apps/frontend/src`，`src/generated` 必须晚于 `schema.prisma`；EE 版还会额外比对
   `--overlay` 里的企业模块。刻意打过期包时加 `--allow-stale`。
2. **结构一致性**：`verify-portable-schema.js`，防止 schema.sql 落后于迁移。
3. 前端产物必须用 `--build-frontend` 构建（清空 `NEXT_PUBLIC_*`，地址在运行期按访问域名推导）。

> `verify.bat` 的 frontend build 也已改为清空 `NEXT_PUBLIC_*`；此前它把
> `http://localhost:3000/api` 硬编码进产物，再用这份产物打包就会让客户机请求自己的 localhost。
