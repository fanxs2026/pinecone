# Pinecone · Enterprise Requirements Management Platform

> English is the primary language for this README. A Chinese version is available at [README.zh-CN.md](./README.zh-CN.md).

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-1.1.0-green.svg)]()
[![CI](https://img.shields.io/badge/CI-passing-brightgreen.svg)]()

Pinecone is an enterprise requirements management platform covering the full lifecycle of **Ideas, Features, Stories and Support tickets**, extended with a complete **product discovery layer (feedback portal / voting / theme aggregation / RICE·ICE priority scoring), a testing loop (cases / runs / plans / CI / manual walkthrough), an open platform (MCP Server / Webhooks / Git & Slack two-way sync / CSV import / structured query DSL), enterprise integration (SSO OIDC·SAML + SCIM provisioning), governance & security (MFA / audit / encrypted backup / recycle bin), and smart experience (AI workspace Q&A / preview-then-confirm AI actions / PWA / Gantt / public roadmap narrative)**. AI is available in the Community edition with per-workspace BYO configuration (each workspace supplies its own model endpoint and key).

---

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Quick Start](#quick-start)
  - [Windows Portable Package (Recommended)](#1-windows-portable-package-recommended)
  - [Docker Compose (Self-Built, Optional)](#2-docker-compose-self-built-optional)
  - [Local Development (from source)](#3-local-development-from-source)
- [Environment Variables](#environment-variables)
- [Project Structure](#project-structure)
- [Scripts](#scripts)
- [Testing & CI](#testing--ci)
- [Documentation](#documentation)
- [License](#license)

---

## Features

### Core Entities & Collaboration
- **Four-entity lifecycle**: Idea (requirement) / Feature / Story (task) / Support ticket — CRUD, status flow, kanban drag-and-drop, clone & promote relations.
- **Entity relations (auto + manual)**: promotions/clones build a traceability chain automatically; any two entities can be linked manually, searchable by title or **entity code** (e.g. `F-2` / `S-9`) across types, bidirectional, deduplicated, unlinkable (traceability links are protected).
- **Release management**: organize requirements and tasks by release cycle, with a switchable list ⇄ Gantt view.
- **Comments / Time tracking / Attachments**: entity comments, TimeEntry logging, MIME-whitelist uploads.
- **Knowledge Base**: spaces / pages / templates / page move / Markdown export, rich text (task lists, tables).
- **Workspace members & roles**: ADMIN / MEMBER / VIEWER, enforced by `WorkspaceRoleGuard`.
- **Realtime collaboration**: Socket.IO WebSocket live updates · **i18n**: 中文 / English (next-intl).

### Product Discovery
- **Feedback Portal**: a login-free public page (`/feedback/:token`) where external customers submit feedback and vote; token-based rate limiting + optional email verification; submissions are tagged `portal` for triage.
- **Voting**: count votes on Idea / Support / Feature, dual-channel (internal signed-in users + portal customers), unique constraint prevents ballot stuffing.
- **Theme aggregation**: merge multiple feedback items into a theme, aggregate total votes, one-click "promote to feature" creating a Feature with the relation written.
- **Priority scoring (RICE / ICE / CUSTOM)**: workspace-configurable weights; **RICE's Reach defaults to the item's vote count**, letting "democracy" directly drive ordering; falls back to manual priority when unset.

### Testing Loop
- **TestCase / TestRun**: case management (step JSON / priority / type), execution marking (PASS/FAIL/BLOCKED), rerun coverage.
- **One-click defect from failure**: a failed execution becomes `Support[type=DEFECT]` with a back-link (with `severity` + `rootCause`).
- **TestPlan + case library**: regression / acceptance / ad-hoc plan batches, bulk pull cases, pass-rate rollup; case library supports **cross-release templates**.
- **Manual walkthrough page**: derive a walkthrough batch from a plan, step through cases continuously (step / expected → PASS/FAIL/BLOCKED + note → one-click defect → prev/next + progress bar).
- **Test automation integration**: import CI JUnit XML results → auto-match / create cases → auto-create execution records → report.
- **Defect-fix tasks**: cloning a `Support[type=DEFECT]` auto-marks the new task as `Story[kind=DEFECT]` (red "defect" badge); tech-debt tasks marked `CHORE` (gray "tech-debt" badge).

### Open Platform
- **MCP Server**: `POST /api/mcp` (JSON-RPC 2.0) with five tools — search entities, get entity, search KB, create story, update status. Authenticated by workspace-scoped API tokens with scopes; every write is audited.
- **Webhook**: endpoint management & event subscription; a single outbox dispatcher fans events out to plugin / Git / Slack subscribers (HMAC signature + replay protection + delivery history).
- **Git two-way sync**: GitHub / GitLab / Gitee webhooks link commits & PRs to entities; PR merge auto-completes the linked task; status changes post comments back to the PR.
- **Slack two-way**: `/pinecone create|help` slash command creates tasks; entity status changes notify a default channel (HMAC-signed callbacks).
- **Generic CI result ingestion**: `POST /ci/results` dual-channel auth (HMAC signature / API Token), receives JUnit results and writes TestRun; supports **GitHub / GitLab / Gitee** inbound events.
- **API Tokens**: available in Community; create / list / revoke with scopes (`mcp`, `mcp:read`, `mcp:write`, `ci:write`); plaintext shown once, only SHA-256 stored.
- **Structured query DSL**: `is:open assignee:me overdue:true type:story` in Cmd+K, or natural language in Ask — both share one execution layer with workspace & team isolation.
- **CSV import**: RFC4180 parsing + injection sanitization + value mapping + reference resolution + per-row error report.

### Enterprise & Governance
- **SSO dual protocol**: **OIDC** (auth code + PKCE + domain whitelist JIT provisioning) · **SAML 2.0** (SP-initiated + ACS assertion verification + SP metadata export), compatible with Entra ID / ADFS / Okta / Ping, etc.
- **SCIM 2.0 user & group provisioning**: IdP auto-syncs users/groups, **group→role mapping** (RBAC, supports exact mapping), Bearer Token auth.
- **Audit admin surface**: platform-level system admin (`isSystemAdmin`) + settings "System Admin" tab for audit query and CSV export.
- **Encrypted backup**: pg_dump → AES-256-GCM encryption + retention policy + decrypt tool.
- **Soft delete + recycle bin**: core entities are soft-deleted and recoverable.
- **Auth**: registration access control (open / whitelist / invite), scrypt password hashing, JWT dual-cookie, password recovery (SMTP).

### Open Core & Editions

Pinecone follows an **Open Core** model: this public repository contains the **Community Edition** (all core entities, discovery, testing loop, CSV import, collaboration, and the enterprise feature *switches*). Advanced governance and enterprise-integration features are delivered as **Pinecone Enterprise** (closed-source overlay, licensed separately).

| Capability | Community | Enterprise |
|---|:---:|:---:|
| Idea / Feature / Story / Support / Release / Test / Hours | ✅ | ✅ |
| Product discovery (votes, themes, feedback portal, scoring RICE/ICE) | ✅ | ✅ |
| CSV import & export (CSV / XLSX / PDF) | ✅ | ✅ |
| Knowledge base (Tiptap collaboration) | ✅ | ✅ |
| API (JWT + API Token scopes, webhook outbox, MCP Server, query DSL) | ✅ | ✅ |
| SSO (OIDC / SAML 2.0) | — | ✅ |
| SCIM 2.0 provisioning | — | ✅ |
| Platform audit log & admin surface | ✅ | ✅ |
| Encrypted backup (AES-256-GCM) & recycle bin | — | ✅ |
| CI result ingestion (JUnit / GitHub·GitLab·Gitee inbound) | ✅ | ✅ |
| Git & Slack two-way sync | ✅ | ✅ |
| Automation rules engine | ✅ (engine) | ✅ (rule management UI) |
| AI capabilities (summary / insights / weekly report / subtask breakdown / theme clustering / KB Q&A / workspace Ask / preview-then-confirm Build, BYO endpoint) | ✅ | ✅ |
| Enterprise licence (`PINE_LICENSE_KEY` env var) | — | ✅ |

> Community deployments run with `PINE_EDITION=community` (default): enterprise endpoints return `403` and enterprise entries are hidden (opening the URL directly shows an "Enterprise feature" notice). Enterprise requires both `PINE_EDITION=enterprise` and a valid `PINE_LICENSE_KEY`; without a licence it falls back to Community automatically.

### Privacy & outbound traffic

Pinecone makes exactly one voluntary outbound request: the update check, a single `GET` of a **public** `version.json` manifest (mirror list in `.env.example`). No instance id, no usage data, no licence key and no entity content is transmitted. Turn it off with `DISABLE_UPDATE_CHECK=true`, or point `UPDATE_MANIFEST_URL` at your own mirror.

### Smart & UX
- **AI capabilities (per-workspace BYO config)**: set your own OpenAI-compatible endpoint + model + API key under Settings → AI service (key encrypted at rest, only last 4 chars shown). Works with DeepSeek / Kimi / Zhipu / OpenAI / self-hosted gateway / local Ollama. Capabilities: workspace & release summary, automated insights, weekly report, subtask breakdown, feedback theme clustering, KB Q&A, **workspace Ask** (entity + KB retrieval with citations and natural-language structured queries), and **AI Build** (LLM generates an action plan → preview → confirm → one-time signed execution). **Every capability degrades gracefully** when unconfigured (template summary / rule results / search results) — never errors.
- **PWA offline**: Service Worker precache + offline fallback, installable to desktop / phone.
- **Draggable Gantt**: drag bars in the release plan view to adjust start/end, drag edges to stretch, drag diamonds to change milestone dates.
- **Public roadmap sharing (NARRATIVE)**: a release cycle can generate a share token exposing a **narrative roadmap** (grouped by status + milestones + multi-release aggregation), with brandable title/color; voters receive in-app / email notifications on status changes.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Monorepo | pnpm + Turborepo |
| Backend | NestJS 11 · Prisma 7 · PostgreSQL 18 · Redis · Socket.IO · JWT dual-cookie (scrypt password hashing) |
| Frontend | Next.js 16 (App Router) · Tailwind CSS 4 · next-intl · TanStack React Query · Zustand · dnd-kit |
| Open Platform | Webhook (HMAC + outbox + built-in delivery loop) · CSV parsing · SSO (OIDC PKCE + SAML 2.0) · SCIM 2.0 |
| Smart | OpenAI-compatible LLM (BYO key) · PWA (Service Worker) · SVG Gantt (zero-dependency) |
| Deployment | **Windows portable package** (bundled Node, needs PostgreSQL 15+; the only official artifact) · Docker Compose (self-built, optional) |

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                  Next.js Frontend (App Router)            │
│  (dashboard) pages+overview │ (auth) login/register │ (kb) │
└────────────────────────┬────────────────────────────────┘
                         │ HTTP(S) / JSON (axios, Bearer JWT + httpOnly cookie)
┌────────────────────────▼────────────────────────────────┐
│                    NestJS Backend (REST API)              │
│  Auth(+Mail) / Workspaces / Ideas / Supports / Features / │
│  Stories / Releases / TimeTracking / KnowledgeBase /      │
│  Dashboard / Comments / Activities / Relations / Uploads  │
│  TestCases / TestPlans / TestAutomation / Webhooks /      │
│  Imports / Sso(SAML) / Scim / Audit / Trash / Ai /        │
│  FeedbackPortal / Votes / Themes / Scores / Ci            │
└────────────────────────┬────────────────────────────────┘
                         │ Prisma ORM
┌────────────────────────▼────────────────────────────────┐
│               PostgreSQL Database (Prisma Schema)         │
└─────────────────────────────────────────────────────────┘
```

- **Auth model**: JWT authentication (`JwtAuthGuard`) + workspace role authorization (`WorkspaceRoleGuard`, role hierarchy `VIEWER < MEMBER < ADMIN`). Access/refresh tokens are transported via **httpOnly cookies** (XSS-safe).
- **Realtime**: Socket.IO gateway is hardened — JWT validation + active-user recheck + per-user connection cap + workspace-membership join check.
- **Entity code**: `{WORKSPACE_SLUG-upper}-{prefix}-{seq}`, prefix `I`=Idea, `F`=Feature, `T`=Story, `S`=Support; generated by an atomic UPSERT on an `entity_counters` table (no race under concurrency).
- **CI**: GitHub Actions (` .github/workflows/ci.yml`) runs gitleaks → pnpm audit → empty-DB `prisma migrate deploy` regression gate → typecheck → unit → e2e key journeys → dual build.

---

## Quick Start

### 1. Windows Portable Package (Recommended)

**The only official distribution artifact** is `pinecone-ce-portable-<version>-win-x64.zip` (Enterprise: `pinecone-ee-portable-<version>-win-x64.zip`). Unzip and run — the package **bundles its own Node runtime and Caddy, needs no Docker, no Node install and no Redis**, and serves HTTPS out of the box. All it requires is a Windows machine that can reach PostgreSQL. Local builds may append a build date to the file name (`...-<version>-<YYYYMMDD>-win-x64.zip`); the contents are identical. Download it from the GitHub **Releases** page (pushing a `v*` tag triggers `.github/workflows/release-portable.yml`, which publishes the zip plus `version.json` and `SHA256SUMS.txt`), or from your delivery contact; build locally with `node scripts/pack-portable.js`.

#### Requirements

| Item | Requirement |
|---|---|
| OS | Windows 10 / 11 x64 |
| Database | PostgreSQL 15 or newer (local or reachable); superuser credentials needed once for initialisation |
| Other | None. No Docker / Node / Redis / Caddy install / toolchain — Node and Caddy are bundled |

#### Steps

1. Unzip the package into its target directory (avoid non-ASCII / spaces in the path; keep the folder layout intact).
2. Double-click **`setup-db.bat`** (once per machine). Enter the PostgreSQL superuser name and password; the script creates the role, the database and all tables, then writes `DATABASE_URL` plus both DB passwords into `.env`.
3. Double-click **`start.bat`**. On the first run it generates this installation's own TLS certificate (`certs/`), then launches the backend (3000), the frontend (6174) and the Caddy HTTPS proxy (6173) minimised, waits for readiness and opens **<https://localhost:6173>**. Caddy installs its local root CA into the current user's Windows trust store automatically; if the browser still warns, fully close and reopen it once.
4. **Register the first account** — with `FIRST_USER_BECOMES_ADMIN=true` the first registered user becomes the platform admin. Afterwards set it to `false` and restart, then add further admins via `REGISTRATION_ADMIN_EMAILS` (**single line, comma-separated** — multi-line is silently ignored).
5. **Tighten registration (recommended for production)**: change `REGISTRATION_MODE` from `open` to `whitelist` or `invite`. There is no `closed` value — `whitelist` with an empty list simply blocks everyone. Restart the backend after editing `.env`.

#### Layout, ports and configuration

| Path / port | Purpose |
|---|---|
| `.env` | **Single source of configuration**; restart after editing |
| `db/schema.sql` | Schema used when initialising the database manually |
| `uploads/` | Uploaded attachments (include in backups) |
| `data/kb-collab/` | Knowledge-base collaboration state |
| `certs/pinecone.crt` · `certs/pinecone.key` | Per-installation self-signed certificate, generated on first start (upstream-only) |
| `logs/backend.log` · `logs/frontend.log` · `logs/caddy.log` | First place to look when debugging |
| `6173` | **Web UI + API over HTTPS** — Caddy, the only browser-facing port |
| `6174` | Frontend process, plain HTTP, loopback only (`FRONTEND_PORT`, `FRONTEND_BIND_HOST`) |
| `3000` | Backend API, loopback only (`/api`, `/api/docs`); `BACKEND_PORT`, `BACKEND_BIND_HOST` |
| `3002` | Knowledge-base collaboration (wss), loopback only; `KB_COLLAB_PORT` |

#### Upgrade, stop, offline

- **Stop**: run `stop.bat` (or close the three minimised windows).
- **Upgrade**: `stop.bat` → replace the program files, **keep `.env`, `uploads/` and `data/`** → `start.bat`.
- **Network behaviour**: one `GET` of the public `version.json` at startup for the update check; nothing is uploaded. Set `DISABLE_UPDATE_CHECK=true` to disable, or point `UPDATE_MANIFEST_URL` at your own mirror.
- **HTTPS**: no setup needed. Caddy listens on `6173` with a locally-trusted certificate and proxies to the backend and frontend over loopback; every other port stays bound to `127.0.0.1`. For a publicly trusted certificate (real domain, no browser warning), point the Caddy site address at your domain and use `tls <cert> <key>` instead of `tls internal` — or put Nginx in front as shown in section 2.
- **LAN access**: other machines use `https://<host-ip>:6173`. Because the bundled certificate only covers `localhost`, expect a one-time browser warning unless you install a certificate with the matching IP/domain.

#### Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `start.bat` says `.env` still contains `CHANGE_ME` | `setup-db.bat` was not run, or DB passwords were not set |
| Backend log shows `table ... does not exist` | Database not initialised — run `setup-db.bat` |
| UI loads but every API call returns 401 / 500 | Port 3000 taken, or `DATABASE_URL` points at the wrong database |
| Browser shows a certificate warning | Caddy's local CA not trusted yet — restart the browser; `certs/pinecone.crt` can also be imported manually |
| Realtime notifications / KB collaboration never connect | Port 6173 open, but `/socket.io/*` must reach the backend — do not edit the `Caddyfile` routes |
| LAN clients cannot connect | Allow port 6173 through Windows Firewall (only `6173` needs to be open) |

### 2. Docker Compose (Self-Built, Optional)

> The Dockerfile and compose files are kept for Linux self-hosting and secondary development. **No official Docker image package is published** — you build it yourself. If the target environment is Windows and you do not want to build images, use the portable package in section 1. For air-gapped Linux, `scripts/release-images.sh <version> ce|ee` exports image tars plus a single-file release zip (the build machine needs registry access).

```bash
# Prepare environment variables (production template lives in docker/)
cp docker/.env.prod.example .env.prod
# Edit .env.prod; at minimum set:
#   DB_PASSWORD / APP_DB_PASSWORD / JWT_ACCESS_SECRET / JWT_REFRESH_SECRET

# Build and start the full stack (postgres + redis + backend + frontend)
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# Check status (expect 4 services Up, postgres/redis healthy)
docker compose -f docker-compose.prod.yml --env-file .env.prod ps

# Backend health check
curl http://localhost:3000/api/health
```

- Frontend: <http://localhost:6173> (`FRONTEND_PORT`)
- API: <http://localhost:3000/api> (`BACKEND_PORT`)
- ⚠️ On first boot the postgres container runs the init script (role + database); tables are applied by `prisma migrate deploy`.

#### HTTPS (required in production)

Always enable TLS in production. Two options:

**Option A: terminate TLS at Nginx (recommended)**

Containers keep speaking HTTP; Nginx serves `https://`:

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

Then use `https://pinecone.example.com/` for the UI and `https://pinecone.example.com/api` for the API.

**Option B: native HTTPS on the backend (no reverse proxy)**

```bash
HTTPS_ENABLED=true
HTTPS_CERT_PATH=/path/fullchain.pem
HTTPS_KEY_PATH=/path/privkey.pem
COOKIE_SECURE=true     # must match HTTPS
```

> **⚠️ With HTTPS, three settings must agree**: (1) frontend `NEXT_PUBLIC_API_URL=https://<domain>/api`; (2) backend `COOKIE_SECURE=true`; (3) `SSO_REDIRECT_BASE_URL` on an https domain. Any mismatch breaks login / SSO / WebSocket.

### 3. Local Development (from source)

Requirements: Node.js ≥ 22.12 (with corepack), pnpm 11 (pinned `pnpm@11.10.0`), PostgreSQL 18, Redis 7.

```bash
# Enable and pin pnpm
corepack enable
corepack prepare pnpm@11.10.0 --activate

# Install dependencies (strict, from lockfile)
pnpm install --frozen-lockfile

# Configure environment (database / JWT / Redis)
cp .env.example .env

# Start dev servers
pnpm dev
# backend:  http://localhost:3000  (NestJS watch)
# frontend: http://localhost:6173  (Next.js dev)
```

> ⚠️ For local dev with HTTPS enabled, the frontend must also align `NEXT_PUBLIC_API_URL` and start with `--experimental-https`; the three protocol settings must agree.

---

## Environment Variables

Key variables (full list in `.env.example` / `docker/.env.prod.example`; **the portable package generates its `.env` via `setup-db.bat`** from the bundled `.env.example`):

| Variable | Required | Purpose |
|---|---|---|
| `PINE_EDITION` | no | `community` (default) \| `enterprise` — enterprise features hidden + 403 at API when community |
| `DATABASE_URL` | yes | PostgreSQL connection (admin user for migrate; `pinecone_app` for runtime) |
| `APP_DB_PASSWORD` | yes | Password for the minimal-privilege `pinecone_app` (DML) user |
| `JWT_ACCESS_SECRET` | yes | ≥32-char random; backend refuses to start if weak |
| `JWT_REFRESH_SECRET` | yes | ≥32-char random |
| `FIELD_ENCRYPTION_SECRET` | recommended | Separate AES-256-GCM key for reversible secrets (SSO clientSecret / webhook secret) |
| `REDIS_URL` | no | Shared state across instances (API-token rate limiting, WS connection counts). Falls back to in-memory when unset — **leave empty for a single-node portable install** |
| `FRONTEND_URL` | yes (prod) | Real frontend origin (CORS + WebSocket allowlist) |
| `API_URL` / `WS_URL` | yes (prod) | Public API / WebSocket base URLs |
| `COOKIE_SECURE` | prod | `true` when behind HTTPS reverse proxy |
| `REGISTRATION_MODE` | prod | `open` \| `whitelist` \| `invite` (fail-closed to `whitelist` if unset) |
| `REGISTRATION_ADMIN_EMAILS` | prod | Comma-separated admin emails (manages whitelist / invites / users) |
| `EMAIL_*` | no | SMTP for password reset / to-do notifications |
| `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` | no | BYO LLM for AI summary (OpenAI-compatible) |

> Generate strong secrets: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`

---

## Project Structure

```
pinecone/
├── apps/
│   ├── backend/            # NestJS 11 API (Prisma + Socket.IO)
│   │   └── src/modules/    # auth / webhooks / imports / sso / audit /
│   │                       # trash / ai / test-automation / test-plans /
│   │                       # feedback-portal / votes / themes / scores / ci ...
│   └── frontend/           # Next.js 16 (App Router + Tailwind 4)
│       └── src/app/        # pages: entity mgmt / testing loop / KB / releases (Gantt) ...
├── docker/
│   ├── backend.Dockerfile
│   ├── frontend.Dockerfile
│   ├── .env.prod.example
│   └── postgres/           # init SQL (creates roles/users, not tables)
├── deliverables/           # docs (user manual / SSO guide / design docs / deploy / reports)
├── scripts/                # utilities (packaging / backup / decrypt / verify)
│   ├── pack-portable.js    # build the Windows portable package -> dist/portable/*.zip
│   ├── smoke-portable.js   # smoke-test the package using its bundled node
│   └── release-images.sh   # optional: self-built Docker image bundle
├── dist/                   # build artifacts (gitignored): portable/*.zip, version.json
├── docker-compose.prod.yml # production full stack (self-built)
├── docker-compose.yml      # local dev infra (postgres + redis)
├── pnpm-workspace.yaml
├── turbo.json
└── package.json
```

---

## Scripts

```bash
# Root (turbo orchestration)
pnpm dev          # start both apps in watch mode
pnpm build        # build both apps
pnpm lint         # lint both apps
pnpm typecheck    # type-check both apps (dependsOn build)
pnpm clean        # remove dist/.next artifacts

# Backend (apps/backend)
pnpm --filter backend dev        # nest start --watch
pnpm --filter backend build      # nest build -> dist/
pnpm --filter backend lint
pnpm --filter backend typecheck  # tsc --noEmit
pnpm --filter backend test       # jest unit
pnpm --filter backend test:e2e   # jest e2e (key journeys)
pnpm --filter backend exec prisma generate
pnpm --filter backend exec prisma migrate deploy

# Frontend (apps/frontend)
pnpm --filter frontend dev       # next dev (port 6173)
pnpm --filter frontend build     # next build
pnpm --filter frontend lint
pnpm --filter frontend typecheck # tsc --noEmit

# Packaging
node scripts/pack-portable.js                  # Windows portable package (bundled Node) -> dist/portable/*.zip
node scripts/smoke-portable.js                 # smoke-test: boot the package with its own node and probe health
scripts/release-images.sh <version> ce         # optional: self-built Docker image bundle for Linux / air-gapped
```

---

## Testing & CI

- **Unit tests**: Jest (`*.spec.ts`). Coverage is still sparse outside the e2e suite — contributions welcome.
- **E2E (key journeys)**: `apps/backend/test/key-journeys.e2e-spec.ts` covers register/login, workspace, 4-entity CRUD, reparent cycle prevention, time tracking, and audit — **10/10 passing**. Run with:
  ```bash
  DATABASE_URL=<e2e-db> REGISTRATION_MODE=open REGISTRATION_ADMIN_EMAILS=e2e-admin@test.local \
    node node_modules/jest/bin/jest.js --config test/jest-e2e.json --runInBand
  ```
  The e2e database should be recreated each run (drop + create + `prisma migrate deploy`).
- **CI gate** (`.github/workflows/ci.yml`): gitleaks secret scan → `pnpm audit` → empty-DB `prisma migrate deploy` regression → frontend/backend typecheck → unit → e2e key journeys → dual build. A `.gitleaks.toml` allowlist prevents false positives from test fixtures.

---

## Documentation

| Document | Description |
|---|---|
| [Deployment Guide (EN)](deliverables/deployment-pinecone-EN.md) | Three options: Windows portable / Docker Compose (self-built) / from source |
| [Deployment Guide (CN)](deliverables/deployment-pinecone-CN.md) | 三选一：Windows 便携包 / Docker Compose 自建 / 源码 |
| Portable package guide (shipped) | `README.txt` / `README_zh_cn.txt` inside the unzipped package — DB setup, start, first admin, upgrade, troubleshooting |
| [Enterprise SSO Guide](deliverables/sso-enterprise-guide-1.0.0.md) | OIDC / SAML / SCIM IdP config cheat-sheet |
| [User Manual 1.1 (source)](deliverables/docs/user-manual-1.1/README.md) | 18-chapter Chinese end-user manual, maintained in this repo and published in the in-product Knowledge Base |
| [USER-GUIDE.md](docs/USER-GUIDE.md) | Single-file offline manual |


---

## License

Pinecone uses a **dual license: AGPL-3.0 (community) + commercial license**:

- **Community**: the source repository is licensed under the [GNU Affero General Public License v3.0](LICENSE). You may freely use, modify, and redistribute it, but if you modify it and offer it as a network service to others, you must release the corresponding modifications (AGPL §13).
- **Commercial**: for enterprise mirror-deployment scenarios, contact the author for a commercial license (not bound by copyleft, allows closed-source integration).

Copyright © 2026 fanxs2026
