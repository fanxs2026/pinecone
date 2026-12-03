# Pinecone Deployment Guide (English)

> Date: 2026-08-21 ｜ Version: Pinecone 2.2.0  
> Covers three deployment options: **Windows portable package (recommended — the only official artifact)**, **Docker Compose (self-built)**, and **native from source**. Self-signed certificates are out of scope—production should use a proper TLS cert provided by the deployer.

---

## Contents

- [1. Prerequisites](#1-prerequisites)
- [2. Option A: Windows Portable Package (Recommended)](#2-option-a-windows-portable-package-recommended)
- [3. Option B: Docker Compose (Self-Built)](#3-option-b-docker-compose-self-built)
- [4. Option C: Native Deployment from Source](#4-option-c-native-deployment-from-source)
- [5. Environment Variables](#5-environment-variables)
- [6. Database Initialization](#6-database-initialization)
- [7. HTTPS & Reverse Proxy](#7-https--reverse-proxy)
- [8. Verification & Health Checks](#8-verification--health-checks)
- [9. Backup & Rollback](#9-backup--rollback)
- [10. Troubleshooting](#10-troubleshooting)

---

## 1. Prerequisites

| Component | Requirement |
| --- | --- |
| OS (portable) | Windows 10 / 11 x64 |
| PostgreSQL (portable) | 15 or newer — the only external dependency |
| Docker / Docker Compose (self-built only) | Recent (Docker 24+ recommended) |
| Node.js (from source only) | ≥ 22.12 (with corepack) |
| pnpm (from source only) | 11 (pinned `pnpm@11.10.0`) |
| PostgreSQL (from source) | 18 |
| Redis (from source, optional) | 7 — omit for a single node |
| OS (from source) | Linux / macOS / Windows (WSL2 recommended) |

In **all** cases, replace secrets with strong random values:

```bash
# JWT secrets (≥32 chars)
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# DB app-user password (≥16 chars)
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

---

## 2. Option A: Windows Portable Package (Recommended)

**This is the only official distribution artifact.** File name: `pinecone-ce-portable-<version>-win-x64.zip` (Enterprise: `pinecone-ee-portable-<version>-win-x64.zip`). The package bundles its own Node runtime — **no Docker, no Node install, no Redis**, and the frontend is a prebuilt standalone tree. Download it from the GitHub Releases page, or build it locally with `node scripts/pack-portable.js`.

### 2.1 Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10 / 11 x64 |
| Database | PostgreSQL 15 or newer (local or reachable); superuser credentials once for initialisation |
| Other | None — Docker / Node / Redis / toolchain are not needed |
| Network | One outbound `GET` of the public `version.json` for the update check; disable with `DISABLE_UPDATE_CHECK=true` |

### 2.2 First-time setup

```bat
:: 1) once per machine: create the role, the database and all tables, then write .env
setup-db.bat

:: 2) start backend (3000) + frontend (6173); the browser opens automatically
start.bat
```

1. `setup-db.bat` asks for the PostgreSQL superuser name/password and writes `DATABASE_URL` plus both DB passwords into `.env`.
2. **The first account you register becomes the platform admin** while `FIRST_USER_BECOMES_ADMIN=true`. Set it to `false` afterwards and restart, then list further admins in `REGISTRATION_ADMIN_EMAILS` (single line, comma-separated).
3. Registration mode: `REGISTRATION_MODE=open|whitelist|invite`. There is no `closed` value — `whitelist` with an empty list blocks everyone. Restart the backend after editing `.env`.

### 2.3 Layout, ports and configuration

| Path / port | Purpose |
| --- | --- |
| `.env` | Single source of configuration; restart after editing |
| `db/schema.sql` + `db/patches/` | Schema for a brand-new database + incremental patches for upgraded instances |
| `uploads/` · `data/kb-collab/` | Attachments · knowledge-base collaboration state (include in backups) |
| `logs/backend.log` · `logs/frontend.log` | Troubleshooting |
| `3000` | API (`/api`, `/api/docs`); override with `BACKEND_PORT` |
| `6173` | Web UI; LAN access `http://<host-ip>:6173`; override with `FRONTEND_PORT` |

### 2.4 Upgrade and troubleshooting

```bat
stop.bat                        :: stop both services
:: replace the program files with the new package, KEEP .env / uploads/ / data/
node bin\patch-db.js --check      :: report missing schema changes (read-only)
node bin\patch-db.js              :: apply db\patches\*.sql in order
start.bat
```

| Symptom | Cause / fix |
| --- | --- |
| `start.bat` says `.env` still contains `CHANGE_ME` | `setup-db.bat` was not run, or DB passwords were not set |
| Backend log shows `table ... does not exist` | Database not initialised — run `setup-db.bat` |
| UI loads but API calls return 401 / 500 | Port 3000 taken, or `DATABASE_URL` points at the wrong database |
| LAN clients cannot connect | Allow port 6173 through Windows Firewall |

> To expose the package publicly, terminate TLS in front of it (section 7). The package itself serves plain HTTP on local ports.

## 3. Option B: Docker Compose (Self-Built)

All services (postgres + redis + backend + frontend) are orchestrated by `docker-compose.prod.yml`—suitable for most production scenarios.

### 3.1 Prepare environment

```bash
cd <project root>
cp docker/.env.prod.example .env.prod
# Edit .env.prod, at minimum set:
#   DB_PASSWORD / APP_DB_PASSWORD / JWT_ACCESS_SECRET / JWT_REFRESH_SECRET
#   FRONTEND_URL / API_URL / WS_URL / REGISTRATION_MODE / REGISTRATION_ADMIN_EMAILS
```

> See [Section 5](#5-environment-variables) and `docker/.env.prod.example` comments for the full list.

### 3.2 Build and start

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

On first boot the postgres container runs `docker/postgres/init-v2/01-init.sh` to create the `pinecone_admin` (DDL) and `pinecone_app` (DML) roles. **Tables are NOT created by the container**: the runtime image ships no Prisma CLI, so apply the schema yourself with `prisma migrate deploy` (DDL user `pinecone_admin`) from a machine or CI job that has the repo — see section 6.

### 3.3 Check status

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
# Expect: postgres/redis healthy, backend/frontend Up
```

- Frontend: <http://localhost:6173> (or `FRONTEND_PORT`)
- Backend API: <http://localhost:3000/api> (or `BACKEND_PORT`)
- KB collab WS: <http://localhost:3002> (or `KB_COLLAB_PORT`)

### 3.4 Offline image bundle (self-built)

Official releases do **not** include Docker images. For air-gapped Linux you build the bundle yourself:

```bash
scripts/release-images.sh 1.0.5 ce        # produces dist/pinecone-ce-*-<ver>-<sha>.tar + a release zip
# on the target host:
unzip pinecone-ce-release-1.0.5-<sha>.zip && cd <package dir>
bash load-and-run.sh                      # or: docker load < *.tar, then compose up -d (no --build)
```

> ⚠️ The bundle has no source tree; **never add `--build`**, or compose tries to rebuild from the directory and fails. postgres/redis are pulled from the registry (or load their tars too in a fully air-gapped setup).

---

## 4. Option C: Native Deployment from Source

For environments with existing PostgreSQL/Redis where you want to run the frontend/backend directly with Node.

### 4.1 Infrastructure (pick one)

- **Use the repo's dev compose for PG/Redis only**:
  ```bash
  docker compose up -d postgres redis
  ```
- Or reuse your existing PostgreSQL 18 + Redis 7 instances.

### 4.2 Create database roles

The no-Docker path does not auto-run the init script, so create the two roles manually (consistent with `docker/postgres/init-v2/01-init.sh`):

```sql
-- run as superuser
CREATE ROLE pinecone_admin LOGIN PASSWORD '<DB_PASSWORD>' CREATEDB;
CREATE ROLE pinecone_app  LOGIN PASSWORD '<APP_DB_PASSWORD>';
CREATE DATABASE pinecone OWNER pinecone_admin;
-- grant DML to pinecone_app after migrate deploy (handled by init script normally)
```

> `pinecone_admin` is for migrations (DDL); `pinecone_app` is for runtime (DML only, least privilege).

### 4.3 Install dependencies

```bash
corepack enable
corepack prepare pnpm@11.10.0 --activate
pnpm install --frozen-lockfile
```

### 4.4 Configure environment

```bash
cp .env.example .env
# Edit .env: DATABASE_URL (pinecone_admin) / APP_DB_PASSWORD / JWT_* / REDIS_URL /
#            FRONTEND_URL / NEXT_PUBLIC_API_URL / NEXT_PUBLIC_WS_URL
```

> If you want the backend to connect as `pinecone_app` at runtime, change `DATABASE_URL` to `pinecone_app@...` (admin is still recommended for the migrate step).

### 4.5 Database migration

```bash
pnpm --filter backend exec prisma generate
pnpm --filter backend exec prisma migrate deploy
```

### 4.6 Build and run backend

```bash
pnpm --filter backend build          # nest build -> apps/backend/dist
NODE_ENV=production node apps/backend/dist/main.js
# or: pnpm --filter backend start
```

### 4.7 Build and run frontend

```bash
# NEXT_PUBLIC_* are inlined at build time—set before build
export NEXT_PUBLIC_API_URL=http://localhost:3000/api
export NEXT_PUBLIC_WS_URL=http://localhost:3000/ws
pnpm --filter frontend build
NODE_ENV=production pnpm --filter frontend start   # defaults to port 3000; use -p 6173
```

> `next start` defaults to port 3000; if colocated with the backend, use a reverse proxy to split paths (`/api` → backend, `/` → frontend), or change the port.

### 4.8 Process management

In production, manage `node dist/main.js` and `next start` with `pm2` or systemd; or use the containerized Option B.

---

## 5. Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `PINE_EDITION` | no | `community` (default) \| `enterprise` |
| `DATABASE_URL` | yes | PG connection (admin for migrate; `pinecone_app` for runtime) |
| `APP_DB_PASSWORD` | yes | `pinecone_app` (DML) password |
| `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` | yes | ≥32-char random; weak value refuses to boot |
| `FIELD_ENCRYPTION_SECRET` | recommended | Separate AES-256-GCM key for reversible secrets (SSO/webhook) |
| `REDIS_URL` | yes | `redis://host:6379` |
| `FRONTEND_URL` | prod | Real frontend origin (CORS + WS allowlist) |
| `API_URL` / `WS_URL` | prod | Public API / WS base URLs |
| `COOKIE_SECURE` | prod | `true` behind HTTPS reverse proxy |
| `REGISTRATION_MODE` | prod | `open` \| `whitelist` \| `invite` (unset defaults fail-closed=whitelist) |
| `REGISTRATION_ADMIN_EMAILS` | prod | Comma-separated admin emails |
| `EMAIL_*` | no | SMTP (password reset / to-do notifications) |
| `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` | no | BYO LLM (OpenAI-compatible) |
| `KB_COLLAB_PORT` | no | KB collab WS port (default 3002) |

---

## 6. Database Initialization

- **Schema is applied uniformly via `prisma migrate deploy`** (init-snapshot table creation was deprecated on 2026-08-21). New-DB flow: postgres healthy → run `prisma migrate deploy` as `pinecone_admin` → app starts.
- **Migration chain is fixed**: empty-DB `migrate deploy` is all-green (64 tables = 64 models), re-run is no-op.
- Backups live in `backups/` (historical snapshots, not required).

---

## 7. HTTPS & Reverse Proxy

Production **must enable TLS**. Recommended: place an LB/reverse proxy (Nginx/Caddy/Traefik/cloud LB) in front of backend(3000)/frontend(3000 or 6173), terminate HTTPS at 443 with a proper cert, and forward plaintext internally. The backend is ready: `TRUST_PROXY` is read, and `COOKIE_SECURE` auto-engages with `x-forwarded-proto: https`.

**Three settings must agree**:
1. Frontend `NEXT_PUBLIC_API_URL=https://<domain>/api` (inlined at build; changing domain requires rebuilding the frontend)
2. Backend `COOKIE_SECURE=true`
3. `SSO_REDIRECT_BASE_URL` etc. use the https domain

Backend native HTTPS (no proxy): set `HTTPS_ENABLED=true` + cert paths + `COOKIE_SECURE=true`.

---

## 8. Verification & Health Checks

```bash
# Backend health
curl http://localhost:3000/api/health

# Frontend reachable
curl -I http://localhost:6173/

# Key-journey E2E (optional, needs a separate e2e DB)
DATABASE_URL=<e2e-db> REGISTRATION_MODE=open REGISTRATION_ADMIN_EMAILS=e2e-admin@test.local \
  node node_modules/jest/bin/jest.js --config test/jest-e2e.json --runInBand
```

After login, verify: create workspace, Idea/Feature/Story CRUD, kanban drag, time logging.

---

## 9. Backup & Rollback

- **Data backup**: `scripts/backup-db.js` runs pg_dump → AES-256-GCM encryption; restore with `scripts/decrypt-backup.js` + backup key. Store off-site and verify recovery periodically.
- **Migration rollback**: Prisma applies migrations in file order; rollback via `prisma migrate resolve` or `prisma migrate deploy` to a prior version (practice on staging first).
- **Image rollback**: releases use immutable tags (`BACKEND_IMAGE_TAG` / `FRONTEND_IMAGE_TAG`); rollback = load previous tar or rebuild old commit. Never use `:latest` as a rollback anchor.

---

## 10. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Backend exits immediately, secret too short | `JWT_*` < 32 chars | Replace with ≥32-char random |
| 403 on enterprise features after login | `PINE_EDITION=community` | Expected—community hides enterprise features |
| "Registration restricted" | `REGISTRATION_MODE` not `open` | Set `open` or add whitelist/invite code |
| WebSocket won't connect | `WS_URL` mismatch / not https | Check `NEXT_PUBLIC_WS_URL` and proxy |
| Attachments inaccessible | Proxy misconfigures `location /uploads` to serve volume | Never serve the volume directly; use `/api/.../download` auth |
| Frontend domain change not applied | `NEXT_PUBLIC_*` needs rebuild | Re-run `pnpm --filter frontend build` after env change |

For detailed production checklists, see [deploy-checklist-prod](./deploy-checklist-prod-2026-08-08.md).
