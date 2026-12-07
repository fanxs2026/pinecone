#!/usr/bin/env node
/**
 * Pinecone portable (zero-install) package builder.
 *
 * Produces one zip that a customer can unzip and double-click on a Windows box
 * with NO Docker, NO Node, NO Redis installed.
 *
 * Layout contract (DO NOT change casually):
 *   <pkg>/apps/backend/dist/main.js   <- main.ts loadEnv(resolve(__dirname,'../../../.env'))
 *                                        resolves exactly to <pkg>/.env at this depth
 *   <pkg>/apps/frontend/server.js     <- Next standalone keep its monorepo nesting
 *   <pkg>/uploads                     <- main.ts useStaticAssets(join(process.cwd(),'uploads'))
 *
 * Design: copy-with-filter, NEVER delete. The host sandbox aborts a process that
 * performs too many unlink/rmdir calls in one run, so pruning happens by
 * skipping files during copy instead of copying then removing.
 *
 * Usage:
 *   node scripts/pack-portable.js [--skip-deps] [--skip-zip] [--api-url=http://localhost:3000/api]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CACHE = path.join(DIST, '.pack-cache');
const DEPS = path.join(CACHE, 'backend-deps');
const STAGE_ROOT = path.join(DIST, 'portable');

const argv = process.argv.slice(2);
const hasFlag = (f) => argv.includes(f);
const getArg = (k, d) => {
  const hit = argv.find((a) => a.startsWith('--' + k + '='));
  return hit ? hit.slice(k.length + 3) : d;
};

const SKIP_DEPS = hasFlag('--skip-deps');
const SKIP_ZIP = hasFlag('--skip-zip');
const BUILD_FRONTEND = hasFlag('--build-frontend');
// Reuse apps/backend/.ee-build/dist when it already contains a fixed build.
// Saves a full recompile; only safe when backend sources are unchanged since.
const REUSE_EE_BUILD = hasFlag('--reuse-ee-build');
const API_URL = getArg('api-url', 'https://localhost:6173/api');
// NOTE: licences are deliberately NOT baked into release packages. A licence is
// per-customer material and is delivered separately by scripts/license-issue.js
// (dist/licenses/<id>.env). The package always ships an empty PINE_LICENSE_KEY.
const VERSION = getArg('version', require(path.join(ROOT, 'package.json')).version || '0.0.0');
// Version manifest knobs for the client-facing update check.
// The manifest itself is emitted to dist/version.json so it can be dropped
// straight onto an object storage bucket (see writeVersionManifest).
const CHANGELOG_ARG = getArg('changelog', '');
const MIN_VERSION = getArg('min-version', '1.0.0');
// The client-facing update check reads version.json from the public repo. If the
// package version and that manifest disagree, shipped instances will keep being
// told a stale "latest" — warn loudly instead of publishing something wrong.
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8'));
  if (manifest.latest !== VERSION) {
    console.warn(
      '[warn] version.json latest=' + manifest.latest + ' but package --version=' + VERSION +
      ' — update version.json before publishing, or clients will not see this release.',
    );
  }
} catch {
  console.warn('[warn] version.json missing or invalid — the update check will report "unavailable".');
}
// Platform suffix is derived from the actual build host, never hardcoded: the
// package carries the host's node.exe, so the name must state what it really is.
const PLATFORM = process.platform === 'win32' ? 'win' : process.platform;
const ARCH = process.arch;

// Edition: ce (default) | ee. EE pulls modules from the private overlay repo at
// build time only; nothing from the overlay is ever written into the public tree.
const EDITION = (getArg('edition', 'ce') || 'ce').toLowerCase();
if (EDITION !== 'ce' && EDITION !== 'ee') fail('unknown --edition: ' + EDITION);
const OVERLAY = getArg('overlay', path.join(ROOT, '..', 'pinecone-overlay'));
// --datestamp[=YYYYMMDD]：包名追加日期戳，便于区分不同批次的产物
// （不带值时自动取当天；stage 目录与 zip 名会一起带上，互不覆盖）
const DATESTAMP = getArg(
  'datestamp',
  hasFlag('--datestamp') ? new Date().toISOString().slice(0, 10).replace(/-/g, '') : '',
).replace(/[^0-9]/g, '');
const PKG_NAME =
  'pinecone-' + EDITION + '-portable-' + VERSION +
  (DATESTAMP ? '-' + DATESTAMP : '') +
  '-' + PLATFORM + '-' + ARCH;
// Build copy lives INSIDE apps/backend so tsc resolves the real node_modules by
// ordinary parent-directory walking. A junction does not survive Node/tsc module
// resolution on this pnpm layout (verified: realpath works, require.resolve fails).
const BUILD_DIR = path.join(ROOT, 'apps/backend/.ee-build');
// --stamp: 打包到带时间戳的新目录，从而完全不必删除上一次的 stage。
// 某些环境里递归删除大目录会被安全钩子拦截，这个开关是它的替代路径。
// zip 产物名仍是不带时间戳的 PKG_NAME.zip，不受影响。
const STAGE_STAMP = hasFlag('--stamp')
  ? '.' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  : '';
// --stage=<dir>：直接指定要操作的 stage 目录（配合 --check-deps 校验历史产物）
const STAGE_OVERRIDE = getArg('stage', '');
const STAGE = STAGE_OVERRIDE
  ? path.resolve(ROOT, STAGE_OVERRIDE)
  : path.join(STAGE_ROOT, PKG_NAME + STAGE_STAMP);

const MB = (n) => (n / 1048576).toFixed(1) + ' MB';
const log = (...a) => console.log('[pack]', ...a);

function fail(msg) {
  console.error('[pack] FATAL: ' + msg);
  process.exit(1);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function sizeOf(p) {
  let total = 0;
  const stack = [p];
  while (stack.length) {
    const cur = stack.pop();
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(cur)) stack.push(path.join(cur, n));
    } else if (st.isFile()) total += st.size;
  }
  return total;
}

// ---------------------------------------------------------------- Caddy source
//
// The portable bundle ships Caddy as a single static binary so customers get
// HTTPS out of the box. On the CI runner (windows-latest) we fetch the official
// release; locally an already-installed copy (winget / --caddy) is preferred
// because the caddyserver.com endpoint is slow from some networks.
const CADDY_VERSION = '2.11.9';
const CADDY_URL =
  'https://github.com/caddyserver/caddy/releases/download/v' + CADDY_VERSION +
  '/caddy_' + CADDY_VERSION + '_windows_amd64.zip';
// Caddy names this asset caddy_<version>_checksums.txt, NOT checksums.txt.
// Using the wrong name returns 404 on every fresh CI runner (no local binary
// to fall back to), which broke the v1.1.1 release. Keep the version in sync.
const CADDY_CHECKSUMS_URL =
  'https://github.com/caddyserver/caddy/releases/download/v' + CADDY_VERSION +
  '/caddy_' + CADDY_VERSION + '_checksums.txt';
const CADDY_ZIP_NAME = 'caddy_' + CADDY_VERSION + '_windows_amd64.zip';
const CADDY_CACHE = path.join(CACHE, 'caddy.exe');

function findWingetCaddy() {
  const base = path.join(
    process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages'
  );
  try {
    for (const d of fs.readdirSync(base)) {
      if (!/^CaddyServer\.Caddy_/i.test(d)) continue;
      const exe = path.join(base, d, 'caddy.exe');
      if (fs.existsSync(exe)) return exe;
    }
  } catch { /* winget not installed */ }
  return null;
}

function downloadCaddy() {
  const zip = path.join(CACHE, 'caddy-' + CADDY_VERSION + '.zip');
  ensureDir(CACHE);
  log('caddy: downloading', CADDY_VERSION, 'from GitHub releases ...');
  try {
    // curl.exe ships with Windows 10+, follows redirects and fails loudly.
    execFileSync('curl', [
      '-fL', '--retry', '3', '--retry-delay', '2', '-o', zip, CADDY_URL,
    ], { stdio: 'inherit' });
  } catch {
    fail(
      'cannot download Caddy ' + CADDY_VERSION + '.\n' +
        '  Provide a local binary instead: --caddy=<path-to-caddy.exe> or CADDY_EXE=<path>.'
    );
  }
  const stat = fs.statSync(zip);
  if (stat.size < 1000000) fail('downloaded Caddy zip looks truncated (' + stat.size + ' bytes)');

  // Verify against the release checksums file. A compromised release asset
  // must never be shipped inside a customer package. Caddy publishes SHA-512
  // digests (128 hex chars), not SHA-256 — pick the algorithm by digest
  // length so a future upstream switch to SHA-256 also keeps working.
  const sums = path.join(CACHE, 'caddy-checksums.txt');
  try {
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', sums, CADDY_CHECKSUMS_URL], { stdio: 'ignore' });
    const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/)
      .find((l) => l.trim().endsWith(CADDY_ZIP_NAME));
    if (!line) fail('checksums.txt has no entry for ' + CADDY_ZIP_NAME);
    const expected = line.trim().split(/\s+/)[0].toLowerCase();
    const algo = expected.length === 128 ? 'sha512' : expected.length === 64 ? 'sha256' : null;
    if (!algo) fail('unrecognised Caddy checksum length: ' + expected.length);
    const actual = crypto.createHash(algo).update(fs.readFileSync(zip)).digest('hex');
    if (expected !== actual) {
      fail('Caddy ' + algo + ' mismatch (expected ' + expected + ', got ' + actual + ')');
    }
    log('caddy: ' + algo + ' verified');
  } catch (e) {
    if (e && e.message && e.message.startsWith('[pack]')) throw e;
    fail('cannot verify Caddy checksum: ' + (e && e.message ? e.message : String(e)));
  }

  // Extract with Python's zipfile first. Expand-Archive silently produced no
  // caddy.exe on windows-latest CI (v1.1.1), with no error because stdio was
  // ignored. Python is already required by zipIt(), so it is always available.
  const py = findPython();
  if (py) {
    try {
      execFileSync(py, ['-c',
        'import sys,zipfile;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        zip, CACHE,
      ], { stdio: 'pipe' });
    } catch (e) {
      const detail = e && e.stderr ? e.stderr.toString().trim() : (e && e.message ? e.message : String(e));
      fail('caddy: python zipfile extraction failed: ' + detail);
    }
  } else {
    // Fallback for a box with no Python at all (the zip step will fail later
    // anyway, but keep the download path functional for --skip-zip debugging).
    try {
      execFileSync('powershell', [
        '-NoProfile', '-Command',
        'Expand-Archive -LiteralPath "' + zip + '" -DestinationPath "' + CACHE + '" -Force',
      ], { stdio: 'pipe' });
    } catch (e) {
      const detail = e && e.stderr ? e.stderr.toString().trim() : (e && e.message ? e.message : String(e));
      fail('caddy: Expand-Archive failed: ' + detail);
    }
  }

  // Do NOT assume caddy.exe sits at the archive root. Upstream has changed the
  // layout before, and a nested entry would leave CACHE/caddy.exe missing even
  // though extraction succeeded. Find it, then normalise to CACHE/caddy.exe.
  const found = [];
  const stack = [CACHE];
  while (stack.length) {
    const cur = stack.pop();
    for (const name of fs.readdirSync(cur)) {
      const p = path.join(cur, name);
      let st;
      try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isDirectory()) stack.push(p);
      else if (name.toLowerCase() === 'caddy.exe') found.push(p);
    }
  }
  const extracted = path.join(CACHE, 'caddy.exe');
  if (!found.length) {
    fail('caddy.exe not found after extracting ' + zip +
      '; cache entries: ' + fs.readdirSync(CACHE).join(', '));
  }
  if (found[0] !== extracted) fs.copyFileSync(found[0], extracted);
  if (!caddyVersion(extracted)) fail('extracted caddy.exe is not executable: ' + extracted);
  return extracted;
}

function caddyVersion(exe) {
  try {
    const out = execFileSync(exe, ['version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/^v?(\d+\.\d+\.\d+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function resolveCaddy() {
  const explicit = getArg('caddy', process.env.CADDY_EXE || '');
  if (explicit) {
    if (!fs.existsSync(explicit)) fail('--caddy path not found: ' + explicit);
    const v = caddyVersion(explicit);
    if (!v) fail('--caddy binary is not executable: ' + explicit);
    log('caddy: using explicit binary', explicit, '(v' + v + ')');
    return explicit;
  }
  if (fs.existsSync(CADDY_CACHE)) {
    const v = caddyVersion(CADDY_CACHE);
    if (v === CADDY_VERSION) {
      log('caddy: using cache', path.relative(ROOT, CADDY_CACHE), '(v' + v + ')');
      return CADDY_CACHE;
    }
    log('caddy: cache version mismatch (' + v + ' != ' + CADDY_VERSION + '), re-downloading');
  }
  const winget = findWingetCaddy();
  if (winget) {
    log('caddy: using winget install', winget);
    return winget;
  }
  return downloadCaddy();
}

// ---------------------------------------------------------------- prune rules

const DROP_FILE_RE = [
  /\.d\.(ts|mts|cts)$/i, // TS declarations: never read at runtime
  /\.map$/i, // sourcemaps
  /^(readme|changelog|history|contributing|code_of_conduct)(\.[a-z]+)?$/i,
  /\.(md|markdown)$/i, // docs (LICENSE/NOTICE kept below)
];
const KEEP_FILE_RE = [/^(license|licence|notice|copying)/i];

// Directory pruning is deliberately minimal: packages use runtime code dirs with
// innocent names (exceljs keeps its workbook builder in lib/doc/). Dropping 'doc'
// or 'test' by name silently breaks them, so only unambiguous tool dirs go.
const DROP_DIR_NAMES = new Set(['.github', '.bin']);

/** Packages that are installed but provably unused at runtime. */
const DROP_PKG_DIRS = new Set([
  // keep this empty unless a package is verified dead: class-validator eagerly
  // requires libphonenumber-js at module load, so it must stay.
]);

/** Prisma ships WASM query compilers for 5 databases x 2 sizes x 2 module formats. */
function prismaRuntimeFilter(relPosix) {
  // relPosix is relative to node_modules, e.g. "@prisma/client/runtime/x.js"
  const inRuntime = relPosix.startsWith('@prisma/client/runtime/');
  if (!inRuntime) return true;
  const base = path.posix.basename(relPosix);
  if (!base.startsWith('query_compiler_')) return true;
  // The generated client hard-requires:
  //   query_compiler_fast_bg.postgresql.js
  //   query_compiler_fast_bg.postgresql.wasm-base64.js
  // Keep every postgresql CJS variant (fast + small) and drop the rest.
  if (!base.includes('.postgresql.')) return false;
  if (base.endsWith('.mjs')) return false; // app is CJS-only
  return true;
}

function keepRel(relPosix) {
  const parts = relPosix.split('/');
  const base = parts[parts.length - 1];

  if (parts.some((p) => DROP_DIR_NAMES.has(p))) return false;
  if (DROP_FILE_RE.some((re) => re.test(base)) && !KEEP_FILE_RE.some((re) => re.test(base))) {
    return false;
  }
  if (relPosix.startsWith('@prisma/client/runtime/')) return prismaRuntimeFilter(relPosix);
  if (relPosix.startsWith('@prisma/client/generator-build/')) return false; // CLI-time only
  if (relPosix.startsWith('@prisma/client/scripts/')) return false; // CLI-time only
  if (relPosix === '.package-lock.json') return false;
  return true;
}

function shouldDropPackage(relPosix) {
  const first = relPosix.split('/')[0];
  if (first.startsWith('@')) {
    const second = relPosix.split('/')[1];
    return DROP_PKG_DIRS.has(first + '/' + second);
  }
  return DROP_PKG_DIRS.has(first);
}

// ------------------------------------------------------------- copy utilities

let copied = 0;
let skipped = 0;
let brokenLinks = 0;

/**
 * pnpm keeps peer dependencies as symlinks; Next's output tracer drops targets it
 * decided are unnecessary, leaving dangling links (react/react-dom/sharp/styled-jsx).
 * Those are never dereferenced at runtime, so skip instead of aborting.
 */
function tryRealpath(p) {
  try {
    const real = fs.realpathSync(p);
    fs.statSync(real);
    return real;
  } catch {
    brokenLinks++;
    return null;
  }
}

function copyFiltered(srcDir, dstDir, filter) {
  ensureDir(dstDir);
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    const dst = path.join(dstDir, name);
    const st = fs.lstatSync(src);
    if (st.isSymbolicLink()) {
      // npm trees are real dirs; pnpm trees are symlinks we must not follow blindly
      const real = tryRealpath(src);
      if (!real) continue;
      const rst = fs.statSync(real);
      if (rst.isDirectory()) copyFiltered(real, dst, filter);
      else {
        ensureDir(path.dirname(dst));
        fs.copyFileSync(real, dst);
        copied++;
      }
      continue;
    }
    if (st.isDirectory()) {
      copyFiltered(src, dst, filter);
    } else {
      if (filter && !filter(dst)) {
        skipped++;
        continue;
      }
      ensureDir(path.dirname(dst));
      fs.copyFileSync(src, dst);
      copied++;
    }
  }
}

function copyTreeWithFilter(srcRoot, dstRoot, keepFn) {
  const walk = (rel) => {
    const srcDir = path.join(srcRoot, rel);
    for (const name of fs.readdirSync(srcDir)) {
      const relChild = rel ? rel + '/' + name : name;
      const src = path.join(srcRoot, relChild);
      const dst = path.join(dstRoot, relChild);
      const st = fs.lstatSync(src);
      if (st.isSymbolicLink()) {
        const real = tryRealpath(src);
        if (!real) continue;
        if (fs.statSync(real).isDirectory()) {
          walk(relChild);
        } else {
          ensureDir(path.dirname(dst));
          fs.copyFileSync(real, dst);
          copied++;
        }
        continue;
      }
      if (st.isDirectory()) {
        walk(relChild);
      } else {
        if (!keepFn(relChild)) {
          skipped++;
          continue;
        }
        ensureDir(path.dirname(dst));
        fs.copyFileSync(src, dst);
        copied++;
      }
    }
  };
  walk('');
}

// ------------------------------------------------- enterprise (EE) build

/**
 * Authoritative module list, read from ee-gate.ts so the packer can never drift
 * from what the runtime will actually import.
 */
function readGateModules() {
  const file = path.join(ROOT, 'apps/backend/src/ee-gate.ts');
  if (!fs.existsSync(file)) fail('ee-gate.ts not found: ' + file);
  const names = new Set();
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/'@ee\/([a-z0-9-]+)\//g)) {
    names.add(m[1]);
  }
  return [...names];
}

/** Fail closed: never ship a CE package that contains enterprise modules. */
function ceDistGuard(distDir) {
  // ee-gate 列的是「EE 构建要动态加载的模块」；其中一部分随后已下沉到社区版
  // （2026-12-05：github→integrations/vcs、api-tokens；2026-12-04：audit 等保加固），
  // 这些模块名在 dist 里出现是**正常的 CE 产物**，不是残留企业构建。
  // 判据：只有「CE 源码里根本没有同名模块」的才算残留。
  const ceModDir = path.join(ROOT, 'apps/backend/src/modules');
  const ceModules = new Set(fs.existsSync(ceModDir) ? fs.readdirSync(ceModDir) : []);
  const gate = readGateModules().filter((n) => !ceModules.has(n));
  const modDir = path.join(distDir, 'modules');
  if (!fs.existsSync(modDir)) return;
  const leaked = fs.readdirSync(modDir).filter((n) => gate.includes(n));
  if (leaked.length) {
    fail(
      'refusing to package CE: ' +
        leaked.join(', ') +
        ' found in ' +
        path.relative(ROOT, modDir) +
        ' (stale enterprise build). Rebuild the backend first.'
    );
  }
}

/**
 * Compile an enterprise backend inside dist/.ee-build, leaving the public tree
 * untouched. Mirrors docker/ backend overlay: every overlay module overwrites a
 * same-named CE module (`automation` is one of those), so the copy is essential.
 */
function buildEnterpriseDist() {
  const overlayModulesDir = path.join(OVERLAY, 'backend', 'modules', 'ee');
  if (!fs.existsSync(overlayModulesDir)) {
    fail(
      'enterprise overlay not found: ' +
        overlayModulesDir +
        '\n  pass --overlay=<path> to point at the private overlay repository.'
    );
  }
  const overlayModules = fs
    .readdirSync(overlayModulesDir)
    .filter((n) => fs.statSync(path.join(overlayModulesDir, n)).isDirectory());
  const gate = readGateModules();

  const missing = gate.filter((n) => !overlayModules.includes(n));
  const extra = overlayModules.filter((n) => !gate.includes(n));
  log('overlay modules:', overlayModules.length, '| ee-gate modules:', gate.length);
  if (missing.length) {
    fail('overlay is missing modules required by ee-gate: ' + missing.join(', '));
  }
  if (extra.length) {
    log('note: overlay also replaces CE modules (not gated):', extra.join(', '));
  }

  const existingDist = path.join(BUILD_DIR, 'dist');
  if (REUSE_EE_BUILD && fs.existsSync(path.join(existingDist, 'main.js'))) {
    log('reusing existing enterprise build ->', path.relative(ROOT, existingDist));
    return existingDist;
  }

  if (fs.existsSync(BUILD_DIR)) fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const beDst = BUILD_DIR;
  ensureDir(beDst);

  log('copying backend sources into build dir ...');
  for (const item of [
    'src',
    'nest-cli.json',
    'tsconfig.json',
    'tsconfig.build.json',
    'package.json',
    'prisma.config.ts',
  ]) {
    const from = path.join(ROOT, 'apps/backend', item);
    if (!fs.existsSync(from)) continue;
    const to = path.join(beDst, item);
    if (fs.statSync(from).isDirectory()) copyFiltered(from, to, null);
    else fs.copyFileSync(from, to);
  }

  // No node_modules copy or junction: .ee-build sits under apps/backend, so tsc
  // finds apps/backend/node_modules by walking up. Keeps the build cheap.

  for (const m of overlayModules) {
    const to = path.join(beDst, 'src', 'modules', m);
    if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true });
    copyFiltered(path.join(overlayModulesDir, m), to, null);
  }
  log('injected', overlayModules.length, 'enterprise modules (build copy only)');

  const nestBin = path.join(ROOT, 'apps/backend/node_modules', '@nestjs/cli/bin/nest.js');
  if (!fs.existsSync(nestBin)) fail('nest CLI not found: ' + nestBin);
  log('compiling enterprise backend ...');
  execFileSync(process.execPath, [nestBin, 'build'], {
    cwd: beDst,
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: '', PINE_EDITION: 'enterprise' },
  });

  const distDir = path.join(beDst, 'dist');
  if (!fs.existsSync(path.join(distDir, 'main.js'))) {
    fail('enterprise build produced no dist/main.js');
  }
  log('enterprise build ok ->', path.relative(ROOT, distDir));
  return distDir;
}

// --------------------------------------------------- 1. inputs

/**
 * Rebuild the frontend with NEXT_PUBLIC_* explicitly emptied.
 *
 * Those vars are build-time text substitutions. Leaving the dev values in place
 * would bake https://localhost:3000 into the bundle and defeat runtime
 * resolution. Empty value => lib/runtime-config.ts derives the address from
 * window.location at runtime, so one artifact serves any host and port.
 */
function buildFrontend() {
  if (!BUILD_FRONTEND) {
    log('frontend build: skipped (pass --build-frontend to rebuild with runtime URLs)');
    return;
  }
  // 与 scripts/verify.bat 共用同一份构建实现，避免「两处构建、两种产物」。
  // 该脚本负责：Node 层把 NEXT_PUBLIC_* 置为空字符串（压住 .env.local）、
  // 构建后自检产物里没有硬编码 localhost。
  log('frontend build: rebuilding with empty NEXT_PUBLIC_* ...');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-frontend-pack.js')], {
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  log('frontend build: done');
}

/** 递归取目录下最新 mtime（跳过构建产物与依赖目录） */
function newestMtime(dir, extraIgnore) {
  const skip = new Set(['node_modules', '.next', 'dist', '.turbo', '.ee-build', ...(extraIgnore || [])]);
  let newest = 0;
  const walk = (d) => {
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (skip.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          const t = fs.statSync(p).mtimeMs;
          if (t > newest) newest = t;
        } catch { /* ignore */ }
      }
    }
  };
  walk(dir);
  return newest;
}

/**
 * 产物新鲜度门禁。
 *
 * 2026-11-26 事故：源码已修、dist 却是旧的，包打出来装上去仍然报错。
 * 「代码改对了」不等于「交付物是新代码」，这里用 mtime 把两者钉死：
 *   · prisma/schema.prisma 改过但没 generate  → 拦
 *   · apps/backend/src 改过但没 nest build     → 拦
 *   · apps/frontend/src 改过但没 next build    → 拦
 * 需要刻意打过期包时用 --allow-stale。
 */
function assertFresh(distDir) {
  if (hasFlag('--allow-stale')) {
    log('freshness check: SKIPPED (--allow-stale)');
    return;
  }

  const schemaMtime = fs.statSync(path.join(ROOT, 'apps/backend/prisma/schema.prisma')).mtimeMs;
  const generatedMtime = newestMtime(path.join(ROOT, 'apps/backend/src/generated'));
  if (generatedMtime < schemaMtime) {
    fail(
      'Prisma client is stale: src/generated is older than prisma/schema.prisma.\n' +
        '  Run: pnpm --filter backend exec prisma generate',
    );
  }

  const beSrcMtime = newestMtime(path.join(ROOT, 'apps/backend/src'), ['generated']);
  const mainJs = path.join(distDir, 'main.js');
  const mainMtime = fs.statSync(mainJs).mtimeMs;
  if (mainMtime < beSrcMtime) {
    fail(
      'Backend build is stale: ' + path.relative(ROOT, mainJs) + ' is older than apps/backend/src.\n' +
        '  Run: pnpm --filter backend build  (EE: rebuild the enterprise dist, do NOT pass --reuse-ee-build)',
    );
  }

  // EE：企业模块来自私有 overlay，不在 apps/backend/src 下，必须单独比对，
  // 否则 --reuse-ee-build 会把旧的企业代码打进包（本次事故的同一类问题）。
  if (EDITION === 'ee') {
    const overlayBe = path.join(OVERLAY, 'backend');
    if (fs.existsSync(overlayBe)) {
      const overlayMtime = newestMtime(overlayBe);
      if (mainMtime < overlayMtime) {
        fail(
          'EE overlay is stale vs build: ' + path.relative(ROOT, mainJs) + ' is older than ' + overlayBe + '.\n' +
            '  Rebuild the enterprise dist (do NOT pass --reuse-ee-build).',
        );
      }
    }
  }

  const feSrcMtime = newestMtime(path.join(ROOT, 'apps/frontend/src'));
  const feBuildFile = [
    'apps/frontend/.next/BUILD_ID',
    'apps/frontend/.next/standalone/apps/frontend/server.js',
  ]
    .map((r) => path.join(ROOT, r))
    .find((p) => fs.existsSync(p));
  if (!feBuildFile) fail('Frontend build output missing. Run: node scripts/pack-portable.js --build-frontend');
  if (fs.statSync(feBuildFile).mtimeMs < feSrcMtime) {
    fail(
      'Frontend build is stale: ' + path.relative(ROOT, feBuildFile) + ' is older than apps/frontend/src.\n' +
        '  Re-run the packer with --build-frontend',
    );
  }

  log('freshness check: ok (backend dist + frontend .next are newer than sources)');
}

function checkInputs(distDir) {
  // The bundle ships the build host's node.exe, so a cross-platform package
  // cannot be produced here. Fail loudly instead of emitting a mislabelled zip.
  if (process.platform !== 'win32') {
    fail('this packer only builds Windows packages (host is ' + process.platform + ')');
  }
  if (process.arch !== 'x64' && process.arch !== 'arm64') {
    fail('unsupported host architecture: ' + process.arch);
  }
  if (!fs.existsSync(path.join(distDir || '', 'main.js'))) {
    fail('backend build output missing: ' + distDir + '/main.js (run nest build first)');
  }
  for (const rel of [
    'apps/frontend/.next/standalone/apps/frontend/server.js',
    'apps/frontend/.next/static',
  ]) {
    if (!fs.existsSync(path.join(ROOT, rel))) {
      fail('missing build artifact: ' + rel + ' (run the frontend build first)');
    }
  }
  assertFresh(distDir);

  // 结构门禁：db/schema.sql 必须覆盖 prisma/schema.prisma，否则装出来的库缺列/缺表
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-portable-schema.js')], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
  } catch {
    fail('portable schema check failed — db/schema.sql is out of sync with prisma/schema.prisma');
  }
}

// --------------------------------------------------- 2. backend production deps

function preparedDeps() {
  const pkgPath = path.join(DEPS, 'package.json');
  const be = require(path.join(ROOT, 'apps/backend/package.json'));
  const pinned = {};
  const unresolved = [];
  for (const name of Object.keys(be.dependencies || {})) {
    const p = path.join(ROOT, 'apps/backend/node_modules', name, 'package.json');
    if (fs.existsSync(p)) pinned[name] = JSON.parse(fs.readFileSync(p, 'utf8')).version;
    else unresolved.push(name);
  }
  if (unresolved.length) fail('cannot resolve exact versions for: ' + unresolved.join(', '));

  ensureDir(DEPS);
  fs.writeFileSync(
    pkgPath,
    JSON.stringify(
      { name: 'pinecone-backend-portable', version: be.version, private: true, dependencies: pinned },
      null,
      2
    )
  );
  return Object.keys(pinned).length;
}

function installDeps() {
  if (SKIP_DEPS && fs.existsSync(path.join(DEPS, 'node_modules'))) {
    log('deps: reusing cache at', path.relative(ROOT, DEPS));
    return;
  }
  const count = preparedDeps();
  log('deps: installing', count, 'pinned production dependencies ...');
  execFileSync(
    process.execPath,
    [
      path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
      'install',
      '--omit=dev',
      '--registry=https://registry.npmmirror.com',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
    ],
    { cwd: DEPS, stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: '' } }
  );
}

// --------------------------------------------------------------- 3. assemble

function writeEnv() {
  const rnd = (n) => crypto.randomBytes(n).toString('hex');
  const body = [
    '# Pinecone portable edition - generated by scripts/pack-portable.js',
    '# Edit DATABASE_URL (and passwords) before the first start.',
    '# CONFIG_VERSION is a layout marker. Do NOT copy .env from an older release:',
    '# start.bat refuses to start if this does not match the program version.',
    'CONFIG_VERSION=' + VERSION,
    'PINE_EDITION=' + (EDITION === 'ee' ? 'enterprise' : 'community'),
    '',
    '# --- database (PostgreSQL 15+) ---',
    'DATABASE_URL=postgresql://pinecone_app:CHANGE_ME@127.0.0.1:5432/pinecone?schema=public',
    'DB_PASSWORD=CHANGE_ME',
    'APP_DB_PASSWORD=CHANGE_ME',
    '',
    '# --- secrets (auto-generated, keep private) ---',
    'JWT_ACCESS_SECRET=' + rnd(32),
    'JWT_REFRESH_SECRET=' + rnd(32),
    'FIELD_ENCRYPTION_SECRET=' + rnd(32),
    '',
    '# --- enterprise licence (REQUIRED for enterprise features) ---',
    '# EE features need a signed licence. Empty / invalid / expired / wrong format',
    '# falls back to community: the service keeps running, EE endpoints return 403.',
    '# Issue one: node scripts/license-sign.js --customer "ACME Ltd" --days 365 --seats 20',
    'PINE_LICENSE_KEY=',
    '',
    '# --- network ---',
    '# Caddy terminates TLS on 6173 and proxies to the frontend on 6174.',
    '# Do not change FRONTEND_PORT to 6173 - that is Caddy\'s listener.',
    'BACKEND_PORT=3000',
    'FRONTEND_PORT=6174',
    'KB_COLLAB_PORT=3002',
    'FRONTEND_URL=https://localhost:6173',
    'API_URL=' + API_URL,
    'WS_URL=' + API_URL.replace(/\/api$/, '').replace(/^https:/, 'wss:').replace(/^http:/, 'ws:') + '/ws',
    '',
    '# --- https ---',
    '# Backend TLS on 3000/3002. The certificate is generated PER INSTANCE on',
    '# first start (bin/gen-cert.js) and never shipped: no shared private key.',
    '# The browser never sees it - Caddy terminates TLS and proxies on loopback.',
    'HTTPS_ENABLED=true',
    'HTTPS_CERT_PATH=certs/pinecone.crt',
    'HTTPS_KEY_PATH=certs/pinecone.key',
    'COOKIE_SECURE=true',
    '# Express trust proxy expects an IP/CIDR or "loopback" - NOT the string "true".',
    'TRUST_PROXY=loopback',
    '# Keep every internal port off the LAN; Caddy 6173 is the only public listener.',
    'BACKEND_BIND_HOST=127.0.0.1',
    '# Next.js itself only speaks plain HTTP - bind it to loopback, never the LAN.',
    'FRONTEND_BIND_HOST=127.0.0.1',
    '',
    '# Allow browser calls from the same host on other ports (LAN IP access).',
    '# Docker/hosted deployments keep the strict FRONTEND_URL allowlist (omit this).',
    'CORS_ALLOW_SAME_HOST=true',
    '',
    '# Frontend talks to the backend through Caddy on the SAME origin as the page.',
    '# Relative paths keep LAN access working (no hardcoded localhost/hostname).',
    'RUNTIME_API_URL=/api',
    'RUNTIME_WS_URL=/ws',
    'KB_COLLAB_URL=/kb-collab',
    '',
    '# --- redis is OPTIONAL: leave blank to use in-memory fallback (single instance) ---',
    'REDIS_URL=',
    '',
    '# --- update check: reads a public JSON manifest, sends nothing ---',
    '# The client only GETs this file; no instance id or usage data is transmitted.',
    'APP_VERSION=' + VERSION,
    '# Leave UPDATE_MANIFEST_URL empty to use the built-in mirror list',
    '# (raw.githubusercontent / fastly.jsdelivr / jsDelivr — tried in parallel).',
    '# Set it only when you host version.json yourself (e.g. object storage).',
    'UPDATE_MANIFEST_URL=',
    'DISABLE_UPDATE_CHECK=false',
    '',
    '# --- storage ---',
    'KB_COLLAB_PERSIST_DIR=./data/kb-collab',
    '',
    '# --- registration: open | whitelist | invite (there is NO "closed") ---',
    '# Portable default is open so a fresh deployment can register the first user.',
    '# whitelist + empty whitelist table = effectively nobody can register.',
    'REGISTRATION_MODE=open',
    '',
    '# The first account registered on a fresh database becomes platform admin.',
    '# Guarded: grants only when the users table has exactly one row, so a second',
    '# registration never inherits admin. Set to false to require the email list below.',
    'FIRST_USER_BECOMES_ADMIN=true',
    '',
    '# --- smtp (optional, can also be set in the admin UI) ---',
    'EMAIL_HOST=',
    'EMAIL_PORT=587',
    'EMAIL_USER=',
    'EMAIL_PASS=',
    'EMAIL_FROM=',
    '',
    '# --- platform admin: comma separated emails ---',
    '# Replace with the real administrator email BEFORE registering that account,',
    '# then restart. Accounts whose email is listed here get the admin console',
    '# (registration whitelist / invite codes / SMTP / licence management).',
    'REGISTRATION_ADMIN_EMAILS=change me to your email',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(STAGE, '.env'), body, 'utf8');
  fs.writeFileSync(path.join(STAGE, '.env.example'), body, 'utf8');
}

const START_BAT = [
  '@echo off',
  'setlocal',
  'cd /d "%~dp0"',
  'title Pinecone',
  '',
  'if not exist "node\\node.exe" (',
  '  echo ERROR: node\\node.exe is missing. The package is incomplete.',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'if not exist ".env" (',
  '  copy /y ".env.example" ".env" >nul',
  '  echo Generated .env - edit DATABASE_URL first, then run start.bat again.',
  '  notepad ".env"',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'findstr /C:"CHANGE_ME" ".env" >nul 2>&1',
  'if not errorlevel 1 (',
  '  echo.',
  '  echo .env still contains CHANGE_ME placeholders.',
  '  echo Edit DATABASE_URL and the two passwords, save, then run start.bat again.',
  '  notepad ".env"',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'rem --- 1.1 changed the port layout and runtime keys. A stale .env from 1.0.x',
  'rem     gives a half-working deployment (login fails with a network error).',
  'rem     Fail fast with the exact list of bad keys instead of wasting hours.',
  '"node\\node.exe" "bin\\check-config.js" ' + VERSION,
  'if errorlevel 1 (',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'if not exist "uploads" mkdir "uploads"',
  'if not exist "logs" mkdir "logs"',
  'if not exist "data\\kb-collab" mkdir "data\\kb-collab"',
  '',
  'if not exist ".db-ready" (',
  '  echo.',
  '  echo NOTE: the database was not initialised by setup-db.bat on this machine.',
  '  echo       On a FIRST run, close this window and run setup-db.bat first.',
  '  echo       Otherwise the backend will log "table does not exist" errors.',
  '  echo.',
  '  timeout /t 8 /nobreak >nul',
  ')',
  '',
  'if not exist "bin\\caddy.exe" (',
  '  echo ERROR: bin\\caddy.exe is missing. The package is incomplete.',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'rem --- TLS: each instance generates its own certificate (never shipped).',
  'rem     Always call the generator: it is idempotent when the pair is intact,',
  'rem     and it also repairs a half-written pair (crt present but key missing).',
  'echo [0/4] Preparing TLS certificate ...',
  '"node\\node.exe" "bin\\gen-cert.js"',
  'if errorlevel 1 (',
  '  echo ERROR: certificate generation failed - see the message above.',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'echo [1/4] Starting backend on internal port 3000 ...',
  'start "pinecone-backend" /min /d "%~dp0" cmd /c "bin\\run-backend.cmd"',
  '',
  'echo [2/4] Waiting for backend ...',
  'timeout /t 10 /nobreak >nul',
  '',
  'rem --- first-deploy admin hint: backend logs FIRST-RUN-ADMIN-PENDING when the',
  'rem     users table is empty and FIRST_USER_BECOMES_ADMIN=true. The backend',
  'rem     window is minimized, so repeat it here where the operator can see it.',
  'findstr /C:"FIRST-RUN-ADMIN-PENDING" "logs\\backend.log" >nul 2>&1',
  'if not errorlevel 1 (',
  '  echo.',
  '  echo ============================================================',
  '  echo   FIRST DEPLOY - NO USER ACCOUNT YET',
  '  echo   The FIRST account you register becomes the platform admin.',
  '  echo   Register now: https://localhost:6173',
  '  echo   Afterwards set FIRST_USER_BECOMES_ADMIN=false in .env',
  '  echo ============================================================',
  '  echo.',
  '  timeout /t 10 /nobreak >nul',
  ')',
  '',
  'echo [3/4] Starting frontend on internal port 6174 ...',
  'start "pinecone-frontend" /min /d "%~dp0" cmd /c "node\\node.exe bin\\run-frontend.js > logs\\frontend.log 2>&1"',
  '',
  'echo [4/4] Starting Caddy HTTPS proxy on https://localhost:6173 ...',
  'start "pinecone-caddy" /min /d "%~dp0" cmd /c "bin\\caddy.exe run --config Caddyfile > logs\\caddy.log 2>&1"',
  'echo Waiting for Caddy ...',
  'timeout /t 5 /nobreak >nul',
  'start "" "https://localhost:6173"',
  '',
  'echo.',
  'echo Pinecone is running at https://localhost:6173',
  'echo Logs: logs\\backend.log  logs\\frontend.log  logs\\caddy.log',
  'echo Close the three minimized windows (or run stop.bat) to shut down.',
  'echo.',
  'echo HTTPS note: Caddy installs its local root CA into your Windows trust store',
  'echo on first run. If the browser still warns, fully restart the browser once.',
  'echo.',
  'pause',
].join('\r\n');

const RUN_BACKEND = [
  '@echo off',
  'cd /d "%~dp0.."',
  'set NODE_ENV=production',
  'rem enterprise builds need node_modules/@ee -> dist/modules (no-op for CE)',
  '"node\\node.exe" "bin\\link-ee.js" 2>nul',
  '"node\\node.exe" "apps\\backend\\dist\\main.js" > "logs\\backend.log" 2>&1',
].join('\r\n');

// Frontend launcher lives in scripts/portable/run-frontend.js (copied verbatim):
// keeping it as a real file avoids escaping traps and lets it be edited/tested.

const STOP_BAT = [
  '@echo off',
  'setlocal',
  'cd /d "%~dp0"',
  'echo Stopping Pinecone ...',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
  '  "Get-CimInstance Win32_Process -Filter \\"Name=\'node.exe\'\\" | Where-Object { $_.CommandLine -like \'*apps\\*dist\\main.js*\' -or $_.CommandLine -like \'*apps\\*server.js*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"',
  'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
  '  "Get-CimInstance Win32_Process -Filter \\"Name=\'caddy.exe\'\\" | Where-Object { $_.CommandLine -like \'*Caddyfile*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"',
  'echo Done.',
  'timeout /t 2 /nobreak >nul',
].join('\r\n');

/**
 * README 用生成函数而不是静态数组：EE 比 CE 多一步「填 licence」，
 * 步骤编号必须连续，不能出现 Step 1 / 3 / 4 这种跳号。
 */
function buildReadme() {
  const steps = [];
  let n = 0;
  const step = (title, lines) => {
    n += 1;
    steps.push('Step ' + n + ' - ' + title);
    for (const line of lines) steps.push('  ' + line);
    steps.push('');
  };

  step('Prepare the database (once per machine)', [
    '1. Install PostgreSQL 15+ and remember the superuser (postgres) password.',
    '2. Double-click setup-db.bat.',
    '   It creates the roles, the database and all tables, then writes',
    '   DATABASE_URL (and the passwords) into .env automatically.',
    '   Give it the superuser name/password when asked.',
  ]);

  if (EDITION === 'ee') {
    step('Activate the enterprise licence', [
      'The package does NOT ship a licence. You receive it separately as a file',
      'or as one line: PINE_LICENSE_KEY=PINECONE-EE....',
      '',
      '1. Open .env, find the line PINE_LICENSE_KEY= and paste the value after',
      '   the equals sign (one single line, no line breaks).',
      '2. Save. The licence is read at startup.',
      '',
      'Without a valid licence the server still starts, but runs as Community:',
      'enterprise endpoints return 403.',
      'Check logs\\backend.log for one of these lines:',
      '  [Edition] declared=enterprise effective=enterprise   <- licensed',
      '  [Edition] declared=enterprise effective=community    <- not licensed',
      'The second line names the reason (missing / expired / bad signature).',
    ]);
  }

  step('Start', [
    'Double-click start.bat. The browser opens https://localhost:6173',
    'Three minimized windows hold the backend, frontend and Caddy; logs\\ has their output.',
    'Caddy installs its local root CA into Windows on first run. If the browser',
    'still shows a certificate warning, fully close and reopen the browser once.',
  ]);

  step('Create the administrator (FIRST RUN ONLY)', [
    'IMPORTANT: the FIRST account you register becomes the platform',
    'administrator. start.bat prints a reminder when no account exists yet.',
    '',
    '1. On the login page choose "Register" and sign up.',
    '2. That account now owns the admin console: registration whitelist,',
    '   invite codes, SMTP settings and (enterprise) licence management.',
    '3. Then open .env and set',
    '        FIRST_USER_BECOMES_ADMIN=false',
    '   and restart, so later registrations never inherit admin rights.',
    '',
    'Adding more administrators: list their emails in ONE line, comma',
    'separated, in REGISTRATION_ADMIN_EMAILS (multi-line does NOT work).',
  ]);

  step('Lock down registration (recommended for production)', [
    'Registration is open by default (REGISTRATION_MODE=open in .env).',
    'Change it to one of:',
    '  whitelist   only emails added to the whitelist table can register',
    '  invite      an invite code (max uses / expiry) is required',
    'There is no "closed" value: whitelist with an empty table means nobody',
    'can register. Restart the backend after editing .env.',
  ]);

  return [
    'Pinecone - ' +
      (EDITION === 'ee' ? 'Enterprise' : 'Community') +
      ' Portable Edition ' +
      VERSION +
      ' (' +
      PLATFORM +
      '-' +
      ARCH +
      ')',
    '======================================================================',
    '',
    'No installation required. Node.js is bundled. Redis is not needed.',
    '',
    'Requirements',
    '  - Windows 10/11 x64',
    '  - PostgreSQL 15 or newer, reachable from this machine',
    EDITION === 'ee'
      ? '  - An enterprise licence key issued for your organisation'
      : '  - Nothing else',
    '',
    ...steps,
    'Prefer to prepare the database yourself',
    '  - create role pinecone_app (owner) and a database owned by it',
    '  - apply db\\schema.sql as that role',
    '  - fill DATABASE_URL / DB_PASSWORD / APP_DB_PASSWORD in .env manually',
    '',
    'Daily use',
    '  start.bat   start everything',
    '  stop.bat    stop everything',
    '',
    'Troubleshooting',
    '  logs\\backend.log    backend output (DB and licence messages appear here)',
    '  logs\\frontend.log   frontend output',
    '  logs\\caddy.log      HTTPS entry (502 = an upstream port is dead; check 6174)',
    '',
    'Ports and access',
    '  6173  web UI + API over HTTPS (Caddy, the only browser-facing port)',
    '  6174  frontend internal HTTP (do not open in a browser)',
    '  3000  backend API internal HTTPS (/api, /api/docs)',
    '  Both are configurable in .env: BACKEND_PORT / FRONTEND_PORT.',
    '  LAN access uses https://<this-machine-ip>:6173 with a matching certificate.',
    '',
    'Notes',
    '  - Uploaded files live in uploads\\',
    '  - Knowledge-base collaboration data lives in data\\kb-collab\\',
    '  - .env is the only place to change settings; restart after editing',
    '  - Upgrading from 1.0.x in place is NOT supported - see the section below.',
    '  - Network: reads a public version manifest once at startup (GET only, nothing is uploaded).',
    '    Set DISABLE_UPDATE_CHECK=true to turn it off, or point UPDATE_MANIFEST_URL at your own mirror.',
    '',
    'Upgrading from 1.0.x',
    '  1.1 changed the port layout (6173 is Caddy TLS; frontend moved to 6174)',
    '  and added required .env keys. A 1.0.x .env will NOT work: the page loads',
    '  but login fails with "cannot connect to server". Do a FRESH deployment:',
    '    1. run stop.bat, then unzip 1.1 into a NEW directory',
    '    2. run setup-db.bat once (reuse the existing PostgreSQL database)',
    '    3. carry over JWT_*_SECRET / FIELD_ENCRYPTION_SECRET / PINE_LICENSE_KEY',
    '       from the old .env (freshly generated keys are also fine)',
    '    4. copy old uploads\\ and data\\kb-collab\\ into the new directory',
    '    5. run start.bat',
    '  If you already upgraded in place, start.bat prints the stale keys.',
    '  Append those lines to .env manually, or delete .env and let start.bat',
    '  regenerate it from .env.example.',
    '',
  ].join('\r\n');
}

const EE_README_EXTRA = [
  'Enterprise notes',
  '  - Licence details are in Step 2 above.',
  '  - Enterprise modules live in apps/backend/node_modules/@ee',
  '  - This package is licensed under a separate commercial EULA (EULA.txt).',
  '    It must not be redistributed or published on any public repository.',
  '',
].join('\r\n');

/**
 * 中文版说明（README_zh_cn.txt）。
 *
 * 结构与英文版一一对应、步骤编号同样动态（EE 多一步许可），便于两版对照。
 * 文件以 UTF-8 + BOM 写入：Win10 以前的记事本只有见到 BOM 才不乱码。
 */
function buildReadmeZh() {
  const steps = [];
  let n = 0;
  const step = (title, lines) => {
    n += 1;
    steps.push('第 ' + n + ' 步 - ' + title);
    for (const line of lines) steps.push('  ' + line);
    steps.push('');
  };

  step('准备数据库（每台机器只需一次）', [
    '1. 安装 PostgreSQL 15 或更高版本，记住超级用户（postgres）的密码。',
    '2. 双击 setup-db.bat。',
    '   它会创建角色、数据库和全部数据表，并自动把 DATABASE_URL',
    '   （以及两个数据库密码）写进 .env。',
    '   过程中会要求输入超级用户的用户名和密码。',
  ]);

  if (EDITION === 'ee') {
    step('激活企业版许可', [
      '本包不包含许可。许可是单独交付给你的，形式是一个文件或一整行：',
      '  PINE_LICENSE_KEY=PINECONE-EE....',
      '',
      '1. 用记事本打开 .env，找到 PINE_LICENSE_KEY= 这一行，',
      '   把许可值粘到等号后面（必须一整行，不能换行）。',
      '2. 保存。许可在启动时读取。',
      '',
      '没有有效许可时服务仍会启动，但按社区版运行：企业版接口返回 403。',
      '在 logs\\backend.log 里看启动那一行即可确认：',
      '  [Edition] declared=enterprise effective=enterprise   许可生效',
      '  [Edition] declared=enterprise effective=community    未生效',
      '第二行会写明原因（缺失 / 已过期 / 签名不匹配）。',
    ]);
  }

  step('启动', [
    '双击 start.bat，浏览器会自动打开 https://localhost:6173',
    '会弹出三个最小化的窗口分别运行后端、前端与 Caddy，输出在 logs\\ 目录下。',
    'Caddy 首次运行会把本地根证书装入 Windows 信任库。若浏览器仍提示证书',
    '警告，把浏览器完全关闭后重开一次即可。',
  ]);

  step('创建管理员账号（仅首次部署）', [
    '重要：你注册的第一个账号会自动成为平台管理员。',
    '系统里还没有任何用户时，start.bat 会打印提示。',
    '',
    '1. 在登录页选择「注册」，完成注册。',
    '2. 该账号即拥有管理后台：注册白名单、邀请码、SMTP 设置，',
    '   以及（企业版）许可管理。',
    '3. 然后打开 .env，把',
    '        FIRST_USER_BECOMES_ADMIN=false',
    '   改掉并重启，避免后续注册的人继承管理员权限。',
    '',
    '增加其他管理员：把邮箱写进 REGISTRATION_ADMIN_EMAILS，',
    '必须写在一行里、用英文逗号分隔（写成多行无效）。',
  ]);

  step('收紧注册（生产环境建议）', [
    '注册默认是开放的（.env 里 REGISTRATION_MODE=open）。可改成：',
    '  whitelist   只有白名单表里的邮箱能注册',
    '  invite      必须提供邀请码（可设使用次数与有效期）',
    '没有 closed 这个值：whitelist + 空白名单 = 谁都注册不了。',
    '修改 .env 后必须重启后端才生效。',
  ]);

  step('双因子认证与紧急救援', [
    '双因子（TOTP）默认关闭。用户在「设置 → 账号安全」自行绑定；',
    '管理员可在「设置 → 系统管理 → 安全策略」把强制档位改成全员强制。',
    '',
    '手机丢了、恢复码也用完，或者唯一的平台管理员被锁在门外时，',
    '管理后台的「重置 MFA」按钮需要先登录，此时用不了。',
    '在解压目录执行下面命令（不需要登录，直接读写数据库）：',
    '',
    '    node\\node.exe scripts\\reset-mfa.js --list',
    '    node\\node.exe scripts\\reset-mfa.js --email=someone@example.com',
    '',
    '  加 --dry-run 先只看不改。每次执行都会写入审计记录。',
    '  完整说明见 docs\\USER-GUIDE.md。',
  ]);

  return [
    'Pinecone - ' +
      (EDITION === 'ee' ? '企业版' : '社区版') +
      ' 便携版 ' +
      VERSION +
      ' (' +
      PLATFORM +
      '-' +
      ARCH +
      ')',
    '======================================================================',
    '',
    '无需安装。已内置 Node.js，不需要 Redis。',
    '',
    '运行要求',
    '  - Windows 10/11 x64',
    '  - PostgreSQL 15 或更高版本，且本机能连上',
    EDITION === 'ee' ? '  - 组织专属的企业版许可密钥' : '  - 无其他依赖',
    '',
    ...steps,
    '自行准备数据库（可选）',
    '  - 创建角色 pinecone_app（作为 owner）和一个归属于它的数据库',
    '  - 用该角色执行 db\\schema.sql',
    '  - 手工填写 .env 里的 DATABASE_URL / DB_PASSWORD / APP_DB_PASSWORD',
    '',
    '日常使用',
    '  start.bat   启动全部服务',
    '  stop.bat    停止全部服务',
    '',
    '排查问题',
    '  logs\\backend.log    后端输出（数据库与许可信息都在这里）',
    '  logs\\frontend.log   前端输出',
    '  logs\\caddy.log      HTTPS 入口（502 = 上游端口没起来，重点查 6174）',
    '',
    '端口与访问',
    '  6173  Web 界面 + API（HTTPS，由 Caddy 提供，浏览器唯一入口）',
    '  6174  前端内部 HTTP（不要直接用浏览器打开）',
    '  3000  后端 API 内部 HTTPS（/api、/api/docs）',
    '  两者都可在 .env 修改：BACKEND_PORT / FRONTEND_PORT',
    '  局域网其他机器访问：https://<本机IP>:6173（需匹配证书）',
    '',
    '注意事项',
    '  - 上传的文件在 uploads\\',
    '  - 知识库协同数据在 data\\kb-collab\\',
    '  - 所有配置只在 .env 里改，改完需重启',
    '  - 1.0.x 不支持原地升级，必须全新部署，详见下面一节',
    '  - 联网：启动时读取一次公开的版本清单（只 GET，不上传任何数据）。',
    '    不想联网就把 DISABLE_UPDATE_CHECK 改成 true；想用自己的镜像就改 UPDATE_MANIFEST_URL。',
    '',
    '从 1.0.x 升级',
    '  1.1 改了端口布局（6173 归 Caddy 的 HTTPS，前端挪到 6174），并新增了',
    '  多个必需的 .env 配置项。沿用 1.0.x 的 .env 会出现「页面能开、登录报',
    '  无法连接服务器」的半瘫状态。请全新部署：',
    '    1. 先运行 stop.bat，把 1.1 解压到一个新目录',
    '    2. 运行一次 setup-db.bat（可复用原来的 PostgreSQL 数据库）',
    '    3. 从旧 .env 抄回 JWT_*_SECRET、FIELD_ENCRYPTION_SECRET、',
    '       PINE_LICENSE_KEY（也可以直接用新生成的密钥）',
    '    4. 把旧的 uploads\\ 和 data\\kb-collab\\ 复制到新目录',
    '    5. 运行 start.bat',
    '  如果已经原地升级过，start.bat 会打印出过时/缺失的配置项；把它们',
    '  手工补进 .env，或删掉 .env 让 start.bat 从 .env.example 重新生成。',
    '',
  ].join('\r\n');
}

const EE_README_EXTRA_ZH = [
  '企业版说明',
  '  - 许可相关见上面「激活企业版许可」那一步。',
  '  - 企业模块位于 apps/backend/node_modules/@ee',
  '  - 本包适用独立的商业许可协议，见 EULA.txt；',
  '    不得再分发，也不得上传到任何公开仓库。',
  '',
].join('\r\n');

const EULA = [
  'PINECONE ENTERPRISE EDITION - END USER LICENSE AGREEMENT',
  '',
  'This software (the "Software") is licensed, not sold, to the authorised',
  'customer identified in the corresponding commercial order. Use of the Software',
  'is permitted only under the terms of a separate, signed commercial license',
  'agreement between you and the licensor.',
  '',
  '1. GRANT. Subject to payment and this Agreement, you may use the Software for',
  '   your internal business operations, for the number of seats / term stated in',
  '   your order.',
  '2. RESTRICTIONS. You shall not: (a) redistribute, sublicense, or make the',
  '   Software available to third parties; (b) reverse engineer, decompile, or',
  '   disassemble the Software except as permitted by applicable law; (c) remove',
  '   or obscure any license or proprietary notices.',
  '3. NO OPEN-SOURCE GRANT. This Enterprise Edition is proprietary. It is NOT',
  '   licensed under AGPL-3.0 or any other open-source license.',
  '4. TERMINATION. Any breach of this Agreement terminates your license',
  '   immediately, and you must cease all use and destroy all copies.',
  '',
  'This is a template. Replace with counsel-reviewed legal terms before',
  'distribution.',
  '',
].join('\r\n');

/**
 * 写中文版 README（UTF-8 + BOM）。抽成独立函数，供 --post-readme 复用：
 * 该模式只更新 stage 里的这一个文件再重新压缩，避免整套重拷贝（在大目录上
 * 拷贝可能被环境卡住）。
 */
function writeReadmeZhOnly() {
  const readmeZh = buildReadmeZh();
  fs.writeFileSync(
    path.join(STAGE, 'README_zh_cn.txt'),
    '\uFEFF' + (EDITION === 'ee' ? readmeZh + '\r\n' + EE_README_EXTRA_ZH : readmeZh),
    'utf8'
  );
}

function writeLaunchers() {
  fs.writeFileSync(path.join(STAGE, 'start.bat'), START_BAT, 'ascii');
  fs.writeFileSync(path.join(STAGE, 'stop.bat'), STOP_BAT, 'ascii');
  const readmeText = buildReadme();
  fs.writeFileSync(
    path.join(STAGE, 'README.txt'),
    EDITION === 'ee' ? readmeText + '\r\n' + EE_README_EXTRA : readmeText,
    'ascii'
  );

  // 中文版：UTF-8 + BOM（\uFEFF）。老版记事本靠 BOM 判编码，无 BOM 会显示乱码。
  writeReadmeZhOnly();
  if (EDITION === 'ee') {
    fs.writeFileSync(path.join(STAGE, 'EULA.txt'), EULA, 'ascii');
  }
  ensureDir(path.join(STAGE, 'bin'));
  fs.writeFileSync(path.join(STAGE, 'bin', 'run-backend.cmd'), RUN_BACKEND, 'ascii');

  // Caddy: HTTPS entry point. Browser -> 6173 (Caddy TLS) -> 6174 frontend / 3000 API.
  const caddySrc = resolveCaddy();
  fs.copyFileSync(caddySrc, path.join(STAGE, 'bin', 'caddy.exe'));
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'Caddyfile'),
    path.join(STAGE, 'Caddyfile')
  );
  // NO certificate is shipped: a shared private key in a public repo is a real
  // risk. Each instance generates its own on first start via bin/gen-cert.js.
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'gen-cert.js'),
    path.join(STAGE, 'bin', 'gen-cert.js')
  );
  log('caddy: bundled at bin/caddy.exe (' + MB(fs.statSync(caddySrc).size) + ')');

  fs.copyFileSync(
    path.join(__dirname, 'portable', 'run-frontend.js'),
    path.join(STAGE, 'bin', 'run-frontend.js')
  );
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'link-ee.js'),
    path.join(STAGE, 'bin', 'link-ee.js')
  );
  // Fail-fast .env validation: blocks stale 1.0.x configs before any service
  // starts. Kept as a real file so the key list is readable and testable.
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'check-config.js'),
    path.join(STAGE, 'bin', 'check-config.js')
  );
  // 双因子救援脚本（手机丢失 / 唯一管理员锁死时的服务器端兜底）。
  // 放在 scripts/ 下而不是 bin/，是为了与源码仓库的手册（docs/USER-GUIDE.md）保持一致路径。
  ensureDir(path.join(STAGE, 'scripts'));
  fs.copyFileSync(
    path.join(__dirname, 'reset-mfa.js'),
    path.join(STAGE, 'scripts', 'reset-mfa.js')
  );
  // 功能手册随包分发（可选）：docs/USER-GUIDE.md 已于 2026-12-05 从公开仓库移除，
  // 手册改为 deliverables/ 下的分章版本，不再随包。文件缺失时跳过并告警，
  // 不能因为一份可选文档把整个打包流程打断。
  const guideSrc = path.join(ROOT, 'docs', 'USER-GUIDE.md');
  if (fs.existsSync(guideSrc)) {
    ensureDir(path.join(STAGE, 'docs'));
    fs.copyFileSync(guideSrc, path.join(STAGE, 'docs', 'USER-GUIDE.md'));
  } else {
    log('docs/USER-GUIDE.md 不在仓库中 — 跳过随包手册（README_zh_cn.txt 仍会生成）');
  }

  // First-run database setup: schema.sql stays a plain auditable file, the
  // Node helper needs no psql on PATH and never pushes passwords through batch.
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'setup-db.bat'),
    path.join(STAGE, 'setup-db.bat')
  );
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'setup-db.js'),
    path.join(STAGE, 'bin', 'setup-db.js')
  );
  ensureDir(path.join(STAGE, 'db'));
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'db', 'schema.sql'),
    path.join(STAGE, 'db', 'schema.sql')
  );

  // 存量库增量补丁（幂等 DDL）。schema.sql 只对全新库生效，已经跑过 setup-db 的
  // 实例要靠 db/patches + bin/patch-db.js 补结构，否则升级后运行期报 P2022。
  const patchSrcDir = path.join(__dirname, 'portable', 'db', 'patches');
  if (fs.existsSync(patchSrcDir)) {
    const patchStageDir = path.join(STAGE, 'db', 'patches');
    ensureDir(patchStageDir);
    for (const f of fs.readdirSync(patchSrcDir)) {
      if (!f.toLowerCase().endsWith('.sql')) continue;
      fs.copyFileSync(path.join(patchSrcDir, f), path.join(patchStageDir, f));
    }
  }
  fs.copyFileSync(
    path.join(__dirname, 'portable', 'patch-db.js'),
    path.join(STAGE, 'bin', 'patch-db.js')
  );
}

/**
 * Next's standalone tree keeps every package under node_modules/.pnpm/<pkg>@<ver>
 * and exposes them only through the internal .pnpm/node_modules symlink layer.
 * Dereferencing those links leaves a tree where `require('@swc/helpers')` from
 * next/dist cannot resolve (the sibling links live in a directory we never copied).
 * Flatten that layer into real top-level packages so plain Node resolution works.
 */
function flattenPnpmLayer(srcStandalone, stage) {
  // Enumerate from the SOURCE tree: the copy step drops dangling links, so the
  // staged .pnpm/node_modules is missing exactly the entries we need to restore.
  const layer = path.join(srcStandalone, 'node_modules', '.pnpm', 'node_modules');
  if (!fs.existsSync(layer)) {
    log('pnpm layer: none (already flat)');
    return;
  }
  const jobs = [];
  for (const name of fs.readdirSync(layer)) {
    const p = path.join(layer, name);
    if (name.startsWith('@')) {
      for (const sub of fs.readdirSync(p)) {
        jobs.push([path.join(p, sub), path.join(stage, 'node_modules', name, sub)]);
      }
    } else {
      jobs.push([p, path.join(stage, 'node_modules', name)]);
    }
  }
  let added = 0;
  let fellBack = 0;
  for (const [src, dst] of jobs) {
    if (fs.existsSync(dst)) continue;
    let real = tryRealpath(src);
    if (!real) {
      // Next's tracer prunes targets it believes are bundled into its server
      // chunks, leaving dangling links that runtime require() still follows
      // (react, react-dom, styled-jsx, sharp). Fall back to the workspace copy.
      const rel = path.relative(layer, src);
      for (const base of [path.join(ROOT, 'apps/frontend/node_modules'), path.join(ROOT, 'node_modules')]) {
        const fb = path.join(base, rel);
        if (!fs.existsSync(fb)) continue;
        real = tryRealpath(fb);
        if (real) {
          fellBack++;
          break;
        }
      }
    }
    if (!real) continue;
    if (fs.statSync(real).isDirectory()) copyFiltered(real, dst, null);
    else {
      ensureDir(path.dirname(dst));
      fs.copyFileSync(real, dst);
      copied++;
    }
    added++;
  }
  log('pnpm layer: flattened', added, 'packages (' + fellBack + ' from workspace fallback)');
}
function patchFrontendUrls() {
  const needleFrom = ['https://localhost:3000', 'wss://localhost:3000'];
  const needleTo = ['http://localhost:3000', 'ws://localhost:3000'];
  const exts = new Set(['.js', '.mjs', '.html', '.json', '.txt', '.rsc']);
  let patched = 0;
  const stack = [path.join(STAGE, 'apps', 'frontend')];
  while (stack.length) {
    const cur = stack.pop();
    for (const name of fs.readdirSync(cur)) {
      const p = path.join(cur, name);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) {
        stack.push(p);
        continue;
      }
      if (!exts.has(path.extname(name).toLowerCase())) continue;
      let s = fs.readFileSync(p, 'utf8');
      const before = s;
      for (let i = 0; i < needleFrom.length; i++) s = s.split(needleFrom[i]).join(needleTo[i]);
      if (s !== before) {
        fs.writeFileSync(p, s, 'utf8');
        patched++;
      }
    }
  }
  log('frontend: rewrote localhost URLs in', patched, 'files');
}

// ------------------------------------------------- 3.5 交付物依赖漂移检查

/**
 * 交付物里的关键依赖是否比本地安装的旧。
 *
 * 背景（2026-11-26）：绿色包的前端来自 .next/standalone，里面**打包着构建时**的
 * 依赖版本。出现过的真实问题：源码把 next 升到 16.4.6、CI 也绿了，但没重打包，
 * 交付物里仍是 16.3.8 —— 带着两个 critical RCE。这类问题源码和 CI 都看不出来，
 * 只有打开包检查才发现。
 *
 * 只告警、不中断：确实需要回归旧版本时不该被卡死，但必须让人看见。
 */
const TRACKED_DEPS = ['next', 'react', 'react-dom'];

function readVersion(baseDir, name) {
  const p = path.join(baseDir, 'node_modules', name, 'package.json');
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')).version || null;
  } catch {
    return null;
  }
}

/** 比较 x.y.z；遇到预发布标记（含非数字段）则放弃比较返回 0 */
function cmpVersion(a, b) {
  const pa = String(a).split('.');
  const pb = String(b).split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number(pa[i] ?? 0);
    const y = Number(pb[i] ?? 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function reportShippedVersions() {
  const shippedList = [];
  const stale = [];

  for (const name of TRACKED_DEPS) {
    const shipped = readVersion(STAGE, name);
    if (!shipped) continue;
    shippedList.push(name + ' ' + shipped);

    // 本地安装版本：优先前端包（依赖真正声明处），其次仓库根
    const local =
      readVersion(path.join(ROOT, 'apps/frontend'), name) || readVersion(ROOT, name);
    if (local && cmpVersion(shipped, local) < 0) {
      stale.push({ name, shipped, local });
    }
  }

  log('shipped deps:', shippedList.length ? shippedList.join(' | ') : '(未找到)');
  if (stale.length === 0) return;

  const bar = '!'.repeat(70);
  console.log('');
  console.log(bar);
  console.log('  WARNING: this package ships OLDER dependencies than the local install');
  for (const s of stale) {
    console.log('    - ' + s.name + ': shipped ' + s.shipped + ' < installed ' + s.local);
  }
  console.log('  .next/standalone carries the versions that existed at build time, so a');
  console.log('  dependency upgrade does NOT reach the package until the frontend is');
  console.log('  rebuilt. Rebuild it before packaging:');
  console.log('    node scripts/pack-portable.js --edition=' + EDITION + ' --build-frontend');
  console.log('  Otherwise the delivered package may contain known vulnerabilities.');
  console.log(bar);
  console.log('');
}

// ------------------------------------------------------------------- 4. zip

/**
 * 版本注入：包里每个可读的版本位都必须是发布版本。
 *
 * 2026-11-26 审计发现：zip 名和 README 写的是 1.0.2，但 stage 里的
 * apps/backend/package.json 仍是仓库的 0.1.0 —— 客户解压自查或任何读
 * package.json.version 的地方都会看到错版本。
 */
function stampVersion() {
  const targets = [
    path.join(STAGE, 'apps', 'backend', 'package.json'),
    path.join(STAGE, 'apps', 'frontend', 'package.json'),
  ];
  for (const p of targets) {
    if (!fs.existsSync(p)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
      pkg.version = VERSION;
      fs.writeFileSync(p, JSON.stringify(pkg, null, 2) + '\n');
    } catch (e) {
      log('WARN version stamp skipped: ' + path.relative(STAGE, p) + ' (' + e.message + ')');
    }
  }
  fs.writeFileSync(
    path.join(STAGE, 'VERSION.txt'),
    'version=' + VERSION + '\npackage=' + PKG_NAME + '\nbuilt=' + new Date().toISOString() + '\n',
  );
  log('version stamped:', VERSION);
}

/**
 * 产出可直接上传对象存储的版本清单（客户端的更新检查读它）。
 * 落在 dist/version.json，与 zip 同级 —— 发版时把这一个文件拖上去即可。
 *
 * 用法：
 *   node scripts/pack-portable.js --version=1.0.5 --changelog="修了什么"
 *   -> dist/version.json { latest, minVersion, releasedAt, changelog }
 *
 * 默认镜像读的是仓库根 version.json，两边不一致时客户端看到的还是旧版本，
 * 所以这里显式提醒同步（早期校验已在 VERSION 解析时打过一次 warn）。
 */
function writeVersionManifest() {
  const manifest = {
    latest: VERSION,
    minVersion: MIN_VERSION,
    releasedAt: new Date().toISOString().slice(0, 10),
    changelog: CHANGELOG_ARG || 'Pinecone ' + VERSION,
  };
  const out = path.join(DIST, 'version.json');
  ensureDir(DIST);
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  log('version manifest ->', path.relative(ROOT, out), '(upload this to your object storage)');
  if (!CHANGELOG_ARG) {
    log('NOTE: no --changelog given; the manifest says "Pinecone ' + VERSION + '". Edit it before uploading to show release notes.');
  }
  log('NOTE: keep the repo-root version.json in sync (default mirrors serve that copy).');
  return out;
}

/** First working Python command on PATH (CI and dev boxes have one). */
function findPython() {
  return ['python', 'python3', 'py'].find((c) => {
    try {
      execFileSync(c, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  });
}

function zipIt() {
  const out = path.join(STAGE_ROOT, PKG_NAME + '.zip');
  const py = findPython();
  if (!py) fail('python not found; cannot build deflate zip');
  execFileSync(py, [path.join(__dirname, 'zip-deflate.py'), STAGE, out, '9'], {
    stdio: 'inherit',
  });
  return out;
}

// -------------------------------------------------------------------- main

(function main() {
  log('version', VERSION, '| edition', EDITION, '| api', API_URL);

  // --manifest-only：只重新生成 dist/version.json，不重新打包。
  // 改了 changelog 想重发清单、或忘了带参数时用，避免等一次完整打包。
  if (hasFlag('--manifest-only')) {
    writeVersionManifest();
    return;
  }

  // --check-deps：只检查已存在的 stage 里关键依赖是否落后，不重新打包。
  // 配合 --stage=<dir> 可校验历史产物。
  if (hasFlag('--check-deps')) {
    if (!fs.existsSync(STAGE)) fail('stage dir not found: ' + STAGE);
    log('checking', path.relative(ROOT, STAGE));
    reportShippedVersions();
    return;
  }

  // --post-readme：只把中文 README 写进已存在的 stage 并重新压缩。
  // 用于环境不允许删除/大规模重拷贝时的小步更新。
  if (hasFlag('--post-readme')) {
    if (!fs.existsSync(STAGE)) fail('stage dir not found: ' + STAGE);
    writeReadmeZhOnly();
    log('wrote README_zh_cn.txt ->', path.relative(ROOT, path.join(STAGE, 'README_zh_cn.txt')));
    const out = zipIt();
    log('re-zipped:', path.relative(ROOT, out));
    return;
  }
  buildFrontend();

  // CE packages a prebuilt dist; EE compiles from a throwaway copy so that the
  // overlay never touches the public working tree.
  let distDir = path.join(ROOT, 'apps/backend/dist');
  if (EDITION === 'ee') {
    distDir = buildEnterpriseDist();
  } else {
    ceDistGuard(distDir);
  }
  checkInputs(distDir);
  installDeps();

  // Remove the @ee junction first: recursive removal must never traverse it, or
  // it walks into dist/modules (same tree) and the whole step stalls.
  const eeLink = path.join(STAGE, 'apps/backend/node_modules', '@ee');
  try {
    if (fs.existsSync(eeLink) || fs.lstatSync(eeLink, { throwIfNoEntry: false })) {
      fs.rmdirSync(eeLink);
      log('removed stale @ee junction from previous stage');
    }
  } catch {
    try {
      fs.unlinkSync(eeLink);
    } catch {}
  }

  if (fs.existsSync(STAGE)) {
    // Single recursive removal (allowed), avoids per-file unlink storms.
    fs.rmSync(STAGE, { recursive: true, force: true });
  }
  ensureDir(STAGE);

  log('copying backend dist ...');
  // 交付包不需要构建期副产物：
  //   .map   运行时不读，且 sources 字段暴露源码文件树
  //   .d.ts  运行时不读，但会把每个模块的接口、字段名、枚举值完整列出来
  // 两者合计约 6.7 MB，去掉后既能缩包，也少一份白送的结构说明。
  const skipBuildArtifacts = (dst) => !dst.endsWith('.map') && !dst.endsWith('.d.ts');
  copyFiltered(distDir, path.join(STAGE, 'apps/backend/dist'), skipBuildArtifacts);
  fs.copyFileSync(
    path.join(ROOT, 'apps/backend/package.json'),
    path.join(STAGE, 'apps/backend/package.json')
  );

  log('copying backend production deps (filtered) ...');
  copyTreeWithFilter(
    path.join(DEPS, 'node_modules'),
    path.join(STAGE, 'apps/backend/node_modules'),
    (rel) => !shouldDropPackage(rel) && keepRel(rel)
  );

  if (EDITION === 'ee') {
    // ee-gate resolves '@ee/<mod>/<mod>.module' at runtime. A copy here would be
    // one directory too shallow for compiled relative imports, and a zip cannot
    // carry a link, so bin/link-ee.js creates the junction at first start.
    log('enterprise: @ee junction is created at startup by bin/link-ee.js');
  }

  // Mirror docker/frontend.Dockerfile exactly: `COPY standalone ./` into the app
  // root, so server.js lands at <pkg>/apps/frontend/server.js with its traced
  // node_modules at <pkg>/node_modules. Next resolves .next relative to __dirname.
  log('copying frontend standalone (dir = <pkg>, same as docker /app) ...');
  // 与后端同理：.map / .d.ts 运行时不读。Next 会在 .next/server 下产出
  // 一批 server 端 sourcemap（实测 sources 为空、不含源码，纯属冗余），一并剔除。
  copyFiltered(
    path.join(ROOT, 'apps/frontend/.next/standalone'),
    STAGE,
    (dst) => !dst.endsWith('.map') && !dst.endsWith('.d.ts')
  );
  copyTreeWithFilter(
    path.join(ROOT, 'apps/frontend/.next/static'),
    path.join(STAGE, 'apps/frontend/.next/static'),
    keepRel
  );
  copyTreeWithFilter(
    path.join(ROOT, 'apps/frontend/public'),
    path.join(STAGE, 'apps/frontend/public'),
    keepRel
  );
  flattenPnpmLayer(path.join(ROOT, 'apps/frontend/.next/standalone'), STAGE);
  // standalone/apps/frontend/node_modules only mirrors `next`; the flattened
  // top-level copy is authoritative, so drop the duplicate.
  fs.rmSync(path.join(STAGE, 'apps/frontend/node_modules'), { recursive: true, force: true });

  log('copying bundled node runtime ...');
  ensureDir(path.join(STAGE, 'node'));
  fs.copyFileSync(
    path.join(path.dirname(process.execPath), 'node.exe'),
    path.join(STAGE, 'node', 'node.exe')
  );

  ensureDir(path.join(STAGE, 'uploads'));
  ensureDir(path.join(STAGE, 'logs'));
  ensureDir(path.join(STAGE, 'data', 'kb-collab'));

  writeEnv();
  writeLaunchers();
  patchFrontendUrls();

  // 版本注入：保证包内 package.json / VERSION.txt 与 zip 名、README 一致
  stampVersion();

  // 更新检查用的版本清单：产出 dist/version.json，可直接拖到对象存储
  writeVersionManifest();

  log('copied files:', copied, '| skipped:', skipped, '| dangling symlinks:', brokenLinks);
  const stageSize = sizeOf(STAGE);
  log('stage size (uncompressed):', MB(stageSize));

  // 交付物依赖漂移检查：包里的 next/react 若比本地安装的旧，醒目告警
  reportShippedVersions();

  if (!SKIP_ZIP) {
    const out = zipIt();
    const zs = fs.statSync(out).size;
    log('zip:', path.relative(ROOT, out), '->', MB(zs));
    if (zs > 100 * 1024 * 1024) {
      log('WARNING: zip exceeds 100 MB budget');
    } else {
      log('OK: within 100 MB budget');
    }
  }
})();
