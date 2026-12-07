'use strict';
/**
 * Portable package: fail-fast .env validation.
 *
 * 1.1 changed the port layout (6173 is now Caddy TLS, frontend moved to 6174)
 * and added required runtime keys. Copying a 1.0.x .env into a 1.1 package
 * produces a half-working deployment (page loads, login fails with a network
 * error) that costs hours to diagnose. start.bat calls this BEFORE starting
 * anything so the operator gets the exact list of stale/missing keys instead.
 *
 * This is validation only - it never rewrites .env. Use:
 *   node bin/check-config.js <expected-version>
 */
const fs = require('fs');
const path = require('path');

const PKG = path.resolve(__dirname, '..');
const ENV_FILE = path.join(PKG, '.env');
const EXPECTED_VERSION = process.argv[2] || '';

const REQUIRED = {
  CONFIG_VERSION: EXPECTED_VERSION,
  FRONTEND_PORT: '6174',
  RUNTIME_API_URL: '/api',
  RUNTIME_WS_URL: '/ws',
  KB_COLLAB_URL: '/kb-collab',
  BACKEND_BIND_HOST: '127.0.0.1',
  FRONTEND_BIND_HOST: '127.0.0.1',
  TRUST_PROXY: 'loopback',
  HTTPS_ENABLED: 'true',
  COOKIE_SECURE: 'true',
};

function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const current = readEnv(ENV_FILE);
const problems = [];
for (const [key, expected] of Object.entries(REQUIRED)) {
  const actual = current[key];
  if (actual !== expected) {
    problems.push(
      '  ' + key + '  expected=' + JSON.stringify(expected) +
      '  actual=' + (actual === undefined ? '(missing)' : JSON.stringify(actual))
    );
  }
}

if (!problems.length) {
  console.log('[config] .env layout OK (CONFIG_VERSION=' + EXPECTED_VERSION + ')');
  process.exit(0);
}

console.error('[config] ERROR: .env is from an older release or incomplete.');
console.error('[config] The following keys are missing or wrong for this program version:');
for (const line of problems) console.error(line);
console.error('');
console.error('[config] 1.0.x -> 1.1 is NOT an in-place upgrade. Do a fresh deployment:');
console.error('[config]   1. run stop.bat, unzip 1.1 into a NEW directory');
console.error('[config]   2. run setup-db.bat once (reuse the existing database)');
console.error('[config]   3. carry over JWT_*_SECRET / FIELD_ENCRYPTION_SECRET /');
console.error('[config]      PINE_LICENSE_KEY from the old .env (fresh keys are also fine)');
console.error('[config]   4. copy old uploads\\ and data\\kb-collab\\ into the new directory');
console.error('[config]   5. run start.bat');
console.error('[config] If you already migrated manually, append the lines above to .env.');
console.error('[config] Or delete .env and let start.bat regenerate it from .env.example.');
process.exit(1);
