#!/usr/bin/env node
'use strict';
/**
 * Pinecone portable - per-instance self-signed certificate generator.
 *
 * Why this exists: the package must NOT ship a shared private key. Every
 * installation generates its own certificate on first start, so one customer's
 * key never decrypts another's traffic and the public repo stays key-free.
 *
 * The cert is upstream-only: the browser talks to Caddy (which issues its own
 * trusted local CA), and Caddy proxies to the backend over this cert with
 * verification skipped on loopback.
 *
 * Two generation paths, tried in order:
 *   1. openssl (fast, present on most dev machines and CI)
 *   2. Windows PowerShell 5.1 + Node assembly (no external dependency at all)
 *
 * Idempotent: existing cert/key pair is kept unless --force is passed.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const PKG = path.resolve(__dirname, '..');
const CERT_DIR = path.join(PKG, 'certs');
const CRT = path.join(CERT_DIR, 'pinecone.crt');
const KEY = path.join(CERT_DIR, 'pinecone.key');
const FORCE = process.argv.includes('--force');
const DAYS = 3650;
const SAN = 'DNS:localhost,IP:127.0.0.1';

const log = (...a) => console.log('[gen-cert]', ...a);

/**
 * Only report OK when BOTH files exist AND the private key actually matches the
 * certificate. A half-written pair (interrupted run, disk full) would otherwise
 * be accepted here and then crash the backend on readFileSync.
 */
function hasPair() {
  try {
    const crtPem = fs.readFileSync(CRT);
    const keyPem = fs.readFileSync(KEY);
    if (!crtPem.length || !keyPem.length) return false;
    const x = new crypto.X509Certificate(crtPem);
    return x.checkPrivateKey(crypto.createPrivateKey(keyPem));
  } catch {
    return false;
  }
}

/** Best-effort: strip inherited ACEs so other local users cannot read the key. */
function tightenKeyAcl() {
  try {
    const me = process.env.USERNAME || '';
    if (!me) return;
    execFileSync('icacls', [KEY, '/inheritance:r', '/grant:r', me + ':F'], { stdio: 'ignore' });
  } catch {
    /* non-fatal: NTFS ACL hardening is best-effort */
  }
}

function fingerprint() {
  try {
    const x = new crypto.X509Certificate(fs.readFileSync(CRT));
    return x.fingerprint256.slice(0, 17) + '… validTo=' + x.validTo;
  } catch {
    return 'unknown';
  }
}

function viaOpenSSL() {
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', KEY, '-out', CRT,
    '-days', String(DAYS), '-nodes',
    '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=' + SAN,
  ], { stdio: 'ignore' });
  if (!hasPair()) throw new Error('openssl produced a non-matching key/cert pair');
  tightenKeyAcl();
  return 'openssl';
}

function viaPowerShell() {
  const paramsFile = path.join(CERT_DIR, '.cert-params.json');
  const ps = [
    "$ErrorActionPreference='Stop';",
    "$c=New-SelfSignedCertificate -Subject 'CN=localhost' -DnsName 'localhost','127.0.0.1'",
    "-CertStoreLocation 'Cert:\\CurrentUser\\My' -NotAfter (Get-Date).AddYears(10)",
    "-KeyAlgorithm RSA -KeyLength 2048 -KeyExportPolicy Exportable",
    "-Provider 'Microsoft RSA SChannel Cryptographic Provider' -KeySpec KeyExchange;",
    '$p=$c.PrivateKey.ExportParameters($true);',
    '$o=[ordered]@{certB64=[Convert]::ToBase64String($c.RawData);',
    'n=[Convert]::ToBase64String($p.Modulus);e=[Convert]::ToBase64String($p.Exponent);',
    'd=[Convert]::ToBase64String($p.D);p=[Convert]::ToBase64String($p.P);',
    'q=[Convert]::ToBase64String($p.Q);dp=[Convert]::ToBase64String($p.DP);',
    'dq=[Convert]::ToBase64String($p.DQ);qi=[Convert]::ToBase64String($p.InverseQ)};',
    '$o|ConvertTo-Json -Compress|Out-File -FilePath \'' + paramsFile + '\' -Encoding ascii;',
    'Remove-Item "Cert:\\CurrentUser\\My\\$($c.Thumbprint)" -Force -ErrorAction SilentlyContinue',
  ].join(' ');

  try {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore' });
    const p = JSON.parse(fs.readFileSync(paramsFile, 'utf8'));
    const u = (b64) => Buffer.from(b64, 'base64').toString('base64url');
    const jwk = {
      kty: 'RSA', n: u(p.n), e: u(p.e), d: u(p.d),
      p: u(p.p), q: u(p.q), dp: u(p.dp), dq: u(p.dq), qi: u(p.qi),
    };
    const keyPem = crypto.createPrivateKey({ key: jwk, format: 'jwk' })
      .export({ type: 'pkcs8', format: 'pem' });
    const certPem =
      '-----BEGIN CERTIFICATE-----\n' +
      p.certB64.replace(/(.{64})/g, '$1\n').trim() +
      '\n-----END CERTIFICATE-----\n';
    fs.mkdirSync(CERT_DIR, { recursive: true });
    fs.writeFileSync(KEY, keyPem, 'utf8');
    fs.writeFileSync(CRT, certPem, 'utf8');
    tightenKeyAcl();
  } finally {
    // Contains the raw RSA parameters (d/p/q) - must never survive a failure.
    try { fs.unlinkSync(paramsFile); } catch { /* already gone */ }
  }
  if (!hasPair()) throw new Error('PowerShell produced a non-matching key/cert pair');
  return 'powershell';
}

function main() {
  if (!FORCE && hasPair()) {
    log('certificate already present, keeping it:', fingerprint());
    return;
  }
  fs.mkdirSync(CERT_DIR, { recursive: true });

  const errors = [];
  for (const [name, fn] of [['openssl', viaOpenSSL], ['powershell', viaPowerShell]]) {
    try {
      const how = fn();
      log('generated with ' + how + ':', fingerprint());
      return;
    } catch (e) {
      errors.push(name + ': ' + (e && e.message ? e.message : String(e)));
    }
  }

  console.error('[gen-cert] FATAL: could not generate a certificate.');
  for (const e of errors) console.error('  - ' + e);
  console.error('  Install Git for Windows (provides openssl) or run start.bat as an');
  console.error('  administrator, then delete certs/ and start again.');
  process.exit(1);
}

main();
