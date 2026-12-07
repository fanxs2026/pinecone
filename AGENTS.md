# Pinecone — AGENTS.md

Quickstart for OpenCode sessions. High-signal facts only.

## Repo structure

pnpm workspace monorepo with Turborepo. Two apps, no shared packages.

```
Pinecone/
├── apps/backend/     # NestJS 11 API + Prisma 7
├── apps/frontend/    # Next.js 16 App Router + Tailwind CSS 4
├── docker/           # Dockerfiles + postgres init SQL
├── docker-compose.yml      # dev: postgres + redis only
├── docker-compose.prod.yml # full stack: postgres + redis + backend + frontend
├── .env               # local dev secrets (gitignored)
├── .env.example       # template (committed)
├── tsconfig.base.json # shared TS config (apps override/extend)
├── turbo.json         # task pipeline
└── pnpm-workspace.yaml
```

- No `packages/` dir exists despite the workspace glob.
- Root `tsconfig.base.json` exists but neither app actually extends it — each app has its own standalone `tsconfig.json` with different settings.

## Commands

### Root (turbo orchestration)

| Command | What |
|---------|------|
| `pnpm dev` | Start both apps in watch mode |
| `pnpm build` | Build both apps |
| `pnpm lint` | Lint both apps |
| `pnpm typecheck` | Type-check both apps (`dependsOn: ["^build"]` — run `pnpm build` first) |
| `pnpm clean` | Remove dist/.next artifacts |

### Backend (`apps/backend/`)

| Command | What |
|---------|------|
| `pnpm --filter backend dev` | `nest start --watch` |
| `pnpm --filter backend build` | `nest build` to `dist/` |
| `pnpm --filter backend lint` | ESLint `src/**/*.ts test/**/*.ts` |
| `pnpm --filter backend typecheck` | `tsc --noEmit` |
| `pnpm --filter backend test` | Jest (unit tests, `*.spec.ts`) |
| `pnpm --filter backend test:e2e` | Jest e2e (`test/jest-e2e.json`, `*.e2e-spec.ts`) |
| `pnpm --filter backend exec prisma generate` | Regenerate Prisma client (output: `src/generated/`) |
| `pnpm --filter backend exec prisma migrate dev` | Run pending migrations |
| `pnpm --filter backend exec prisma db seed` | Seed via `tsx prisma/seed.ts` |

### Frontend (`apps/frontend/`)

| Command | What |
|---------|------|
| `pnpm --filter frontend dev` | `next dev --https` (port **6173**, not 5173) |
| `pnpm --filter frontend build` | `next build` |
| `pnpm --filter frontend lint` | `eslint .`（flat config，`eslint.config.mjs`） |
| `pnpm --filter frontend typecheck` | `tsc --noEmit` |

## Setup (local dev)

```bash
pnpm install
docker compose up -d postgres redis      # start infra
pnpm --filter backend exec prisma migrate dev  # apply migrations
pnpm --filter backend exec prisma db seed       # seed (currently no-op)
pnpm dev  # or filter-specific: pnpm --filter backend dev
```

Backend: `http://localhost:3000`, Swagger: `http://localhost:3000/api/docs`
Frontend: `https://localhost:6173` (self-signed cert)

**Env**: Root `.env` read by backend's `prisma.config.ts` (does `dotenv` from `../../.env`). Both dev servers read from root `.env`. Frontend uses `NEXT_PUBLIC_*` vars.

### Runtime topologies (two different port semantics — do not mix them up)

| Topology | Frontend listens on | Browser-facing entry |
|---|---|---|
| Local dev | Next dev with `--https` on **6173** | 6173 directly |
| Portable package / production | Next on **6174**, plain HTTP, loopback only | **Caddy on 6173** terminates TLS and proxies |

**Proxy routes the portable package relies on** (`scripts/portable/Caddyfile`): `/api/*` and
`/socket.io/*` → `127.0.0.1:3000`, `/kb-collab/*` → `127.0.0.1:3002`, everything else → `127.0.0.1:6174`.

> ⚠️ **Socket.IO path trap**: `io('/ws')` uses `/ws` as a **namespace**; the engine.io handshake
> always happens on the default **`/socket.io/`**. A proxy that only forwards `/ws` leaves the
> browser polling a 404 — the UI works but realtime updates and KB collaboration silently never
> connect. Keep `/socket.io/*` in any reverse-proxy config.

## Database

- PostgreSQL 18.4, Prisma 7 with `@prisma/adapter-pg` (PgAdapter)
- Two DB users: `pinecone_admin` (owns schema, DDL) and `pinecone_app` (DML, read/write)
- Prisma client generated to `apps/backend/src/generated/` (CJS module format)
- Prisma config file: `apps/backend/prisma.config.ts` overrides default schema path and datasource URLs
- Shadow database required for migrations (`SHADOW_DATABASE_URL`)
- Schema has `tags` (String[]) on Idea, Feature, Support models for keyword labels
- `Attachment` model for file uploads (polymorphic via entityType/entityId, category: FILE|SCREENSHOT)
- `TimeEntry` supports both story-bound and entity-bound entries (optional storyId + entityType/entityId)

## Backend architecture

- NestJS 11 with Express platform
- Global prefix: `/api` (set in `main.ts`)
- Global ValidationPipe: `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`
- CORS: reads `FRONTEND_URL` env var (defaults to `https://localhost:6173`)
- Swagger docs at `/api/docs` with Bearer auth
- PrismaModule is `@Global()`, so every module gets PrismaService without re-importing
- Path aliases: `@/*` → `src/*`, `@generated/*` → `src/generated/*`
- Auth: JWT access (15m) + refresh (7d) tokens via Passport. Refresh tokens stored as bcrypt hash, rotated on every use.
- Entity code format: `{SLUG}-{PREFIX}-{SEQUENCE4}` — IDEA→I, FEATURE→F, SUPPORT→S. Uses scan+increment, retries on unique violation.
- Auth cookie for frontend middleware: `pinecone-auth` (just a marker; actual auth is Bearer header + zustand persist)

### API route pattern

All entity routes scoped under workspace:
```
/workspaces/:wsId/{ideas|releases|features|stories|supports|workflows|time-entries|comments|history|relations}
```

### Module list

Auth, Workspaces, Ideas, Releases, Features, Stories, Supports, Workflows, TimeTracking, Realtime (Socket.IO), Activities, Comments, Relations, Uploads, AI, KnowledgeBase, Search, Dashboard(s), Reports, Votes, Scores, Themes, FeedbackPortal, Marketplace, Imports, TestCases/Plans/Automation, Notifications, Sprints, SavedViews, CustomFields, Telemetry,
**Integrations** (outbox dispatcher + VCS + Slack subscribers), **Mcp** (`POST /api/mcp`, JSON-RPC 2.0), **Query** (DSL + shared execution layer), **ApiTokens**, **Security**, **Audit**. Community-only after 2026-12-05: VCS inbound + API Token management + audit (no `@ee/` refs).

### Security hardening（三级等保，2026-12-04）

三个模块，别重复实现：

- `modules/security/` — `SecurityPolicyService`（口令强度/有效期/锁定、会话超时、MFA 档位，存 `settings` 表 key=`security.policy`）、`SessionService`（access token 带 `sid`，请求时校验会话）、`MfaService`（TOTP 绑定/校验/恢复码）。**只提供 service，不挂路由**（避免与 AuditModule 循环依赖）。
- `modules/security/security-admin.controller.ts` + `security-admin.module.ts` — `GET/PUT /admin/security/policy`（SystemAdminGuard）。
- `modules/audit/` — `AuditService`（哈希链写入 + `GET /admin/audit/{logs,verify}` + `POST /admin/audit/archive`）。

关键实现约定（踩过的坑）：

- 口令哈希用 `common/utils/password.ts`（scrypt，兼容 bcrypt）。**不要在别处再写一份**——MfaService 曾用 `bcrypt.compare` 校验 scrypt 口令，导致"双因子永远关不掉"。
- 审计链串行化用 `$executeRawUnsafe('SELECT pg_advisory_xact_lock($1::bigint)')`：`$queryRaw` 会因该函数返回 `void` 而报 `UnsupportedNativeDataType`（P2010）；参数必须 `::bigint`，否则匹配到 `(int,int)` 重载报函数不存在。
- `mfaToken` 与 access token 同签名密钥，`JwtStrategy` / `kb-collab` / `realtime.gateway` 都必须拒绝带 `scope` 的 token，否则双因子可被绕过。
- 新增 Nest 类时 typecheck 查不出 `@Injectable()` 缺失（运行期才会 `this.xxx undefined`），改完必须看一眼启动日志或跑冒烟。

### Guards (in `common/guards/`)

- `JwtAuthGuard` — requires valid JWT access token
- `WorkspaceRoleGuard` — checks workspace membership + role hierarchy (`VIEWER < MEMBER < ADMIN`)
- `OwnershipGuard` — checks entity ownership

### Decorators (in `common/decorators/`)

- `@CurrentUser()` — extracts user from request
- `@Roles('ADMIN')` — required role for WorkspaceRoleGuard

## Frontend architecture

- Next.js 16 App Router, TSX strict mode, `@/*` alias to `src/*`
- Tailwind CSS 4 with `@tailwindcss/postcss` (PostCSS plugin, not the classic Tailwind config)
  - **No `tailwind.config.*` file** — Tailwind v4 uses CSS-based config in `globals.css`
- Layout: `(auth)/` (login/register, public), `(dashboard)/` (protected by middleware)
- Auth proxy (`proxy.ts`, mutually exclusive with `middleware.ts`): checks `pinecone-auth` cookie. Public: `/login`, `/register`. Protected: most app routes.
- State: Zustand (auth + workspace selection) persisted to localStorage. TanStack React Query (server data, staleTime: 60s, retry: 1).
- API client: Axios with auto-refresh token queue (deduplicates concurrent 401 retries).
- UI: shadcn-style components in `components/ui/` (button, card, input, avatar, badge, label, skeleton)
- Realtime: Socket.IO client (`hooks/use-realtime.ts`)
- DnD: `@dnd-kit` (sortable features/stories)
- Lint = ESLint 9 flat config（`eslint.config.mjs`，extends `eslint-config-next/core-web-vitals`）。Next 16 已移除 `next lint`，不要再用。忽略 `.next/` 与 **`.next-dev/`**（dev 模式 Turbopack 产物，误入会导致 20+ 条假 error）
- Tag auto-suggest: `GET /workspaces/:wsId/tags` returns all unique tags across Idea/Feature/Support
- File uploads stored on disk under `uploads/`, served statically at `/uploads/` via Express
- Log work (time entry) available on all entity detail pages via `LogWorkDialog` component

## Testing quirks

- Backend: **220 unit tests** (`*.spec.ts`) + **17 e2e** (`test/key-journeys.e2e-spec.ts` + `app.e2e-spec.ts`) — all green as of 2026-12-05.
- E2E requires a fresh `pinecone_e2e` DB (drop + create + `prisma migrate deploy`), `REGISTRATION_MODE=open`, JWT secrets; uses Supertest (no listening port).
- Frontend: `vitest` in devDependencies but **no vitest config or test files**; typecheck (`tsc --noEmit`) is the gate.
- Snapshot workflows: none

## Docker

- Dev: `docker compose up -d postgres redis` — PostgreSQL on 5432, Redis on 6379
- Prod: `docker compose -f docker-compose.prod.yml up -d` — full stack
- Dockerfiles use Node 22 Alpine, multi-stage builds with corepack + pnpm
- Prod backend init SQL creates restricted `pinecone_app` user (MQL-only, no DDL)

## Known issues (from code analysis)

1. WebSocket (Socket.IO) has zero authentication — no guard on the gateway
2. Hardcoded DB password and JWT secrets in `.env` committed to git history
3. `WorkspacesController` has no auth guard — publicly accessible
4. Entity code generator uses scan+increment (not atomic counter) — race condition under concurrent requests
5. Prisma generates ESM-first client (via `moduleFormat: "cjs"`) but the adapter pattern may fail with certain TS targets
6. `RelationType` enum has `CLONED` but code generator only handles IDEA/FEATURE/SUPPORT — STORY and relations missing

## What NOT to do

- Do NOT add `@ts-ignore`, `@ts-expect-error`, or `as any` to suppress type errors
- Do NOT add new packages to the workspace glob without verifying `packages/` exists
- Do NOT edit generated code in `apps/backend/src/generated/` — always run `prisma generate`
- Do NOT commit `.env` or any real secrets
- Do NOT refactor while fixing bugs — fix minimally, stay within module boundaries
