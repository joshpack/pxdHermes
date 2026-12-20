'use strict';
// Self-update from GitHub Releases (the main download for pxd desktop apps). The app checks the latest
// published release of joshpack/pxdHermes; publishing a release stays Josh's decision.
//
// Linux installs are an AppImage unpacked into a folder (~/Apps/pxdHermes, no FUSE needed) or the
// AppImage file itself. An update downloads the new AppImage, checks it against the release's SHA256SUMS,
// then swaps it in (keeping the old copy until the next start, and putting it back if the swap fails).
// Anywhere else (Windows, a pacman install in /opt) the app only offers the release page.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REPO = 'joshpack/pxdHermes';
const API = 'https://api.github.com';

function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' } : null;
}
// True when version a is newer than b. A pre-release sorts before its release.
function isNewer(a, b) {
  const x = parseVersion(a); const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i];
  if (x.pre === y.pre) return false;
  if (!x.pre) return true;
  if (!y.pre) return false;
  return x.pre > y.pre;
}

// Asset download URLs must point at this repository's releases on GitHub (they then redirect to GitHub's CDN).
function trustedAssetUrl(url, apiBase) {
  if (apiBase !== API) return true; // tests point at a local mock server
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'github.com' && u.pathname.startsWith(`/${REPO}/releases/download/`);
  } catch { return false; }
}

async function checkForUpdate({ currentVersion, apiBase = API, fetchImpl = fetch, arch = process.arch } = {}) {
  const res = await fetchImpl(`${apiBase}/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pxd-hermes-updater' },
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) return { available: false, currentVersion, reason: 'No published release yet.' };
  if (!res.ok) throw new Error(`GitHub answered ${res.status} when checking for updates`);
  const rel = await res.json();
  const version = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const archRe = arch === 'arm64' ? /(arm64|aarch64)\.AppImage$/i : /(x86_64|x64|amd64)\.AppImage$/i;
  const appImage = assets.find((a) => archRe.test(a.name)) || assets.find((a) => /\.AppImage$/i.test(a.name) && !/(arm64|aarch64)/i.test(a.name));
  const sums = assets.find((a) => /^SHA256SUMS(\.txt)?$/i.test(a.name));
  const pageUrl = /^https:\/\/github\.com\//.test(rel.html_url || '') || apiBase !== API ? rel.html_url : `https://github.com/${REPO}/releases`;
  return {
    available: isNewer(version, currentVersion),
    currentVersion, version, notes: String(rel.body || '').slice(0, 4000), pageUrl,
    publishedAt: rel.published_at || null,
    appImage: appImage && trustedAssetUrl(appImage.browser_download_url, apiBase) ? { name: appImage.name, url: appImage.browser_download_url, size: appImage.size || 0 } : null,
    sums: sums && trustedAssetUrl(sums.browser_download_url, apiBase) ? { name: sums.name, url: sums.browser_download_url } : null,
  };
}

// Where and how this copy of the app can update itself, or why it cannot.
function installKind({ platform = process.platform, env = process.env, execPath = process.execPath } = {}) {
  if (platform !== 'linux') return { canInstall: false, why: 'Updates on this system install from the release page.' };
  if (env.APPIMAGE) {
    const file = env.APPIMAGE;
    try { fs.accessSync(path.dirname(file), fs.constants.W_OK); } catch { return { canInstall: false, why: `Cannot write to ${path.dirname(file)}.` }; }
    return { canInstall: true, mode: 'appimage', target: file };
  }
  const dir = path.dirname(execPath);
  if (!fs.existsSync(path.join(dir, 'resources', 'app.asar'))) return { canInstall: false, why: 'This copy was not installed from an AppImage.' };
  try { fs.accessSync(path.dirname(dir), fs.constants.W_OK); fs.accessSync(dir, fs.constants.W_OK); } catch {
    return { canInstall: false, why: `Cannot write to ${dir} (installed by the system package manager?).` };
  }
  return { canInstall: true, mode: 'folder', target: dir, exe: path.basename(execPath) };
}

async function download(url, dest, { fetchImpl = fetch, onProgress, expectedSize = 0 } = {}) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': 'pxd-hermes-updater' }, redirect: 'follow', signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${path.basename(dest)}`);
  const total = Number(res.headers.get('content-length')) || expectedSize;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(dest, { mode: 0o600 });
  let got = 0;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk); got += chunk.length;
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      onProgress?.(got, total);
    }
  } finally { await new Promise((ok) => out.end(ok)); }
  return hash.digest('hex');
}

function expectedHash(sumsText, name) {
  for (const line of String(sumsText).split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && path.basename(m[2].trim()) === name) return m[1].toLowerCase();
  }
  return null;
}

function runExtract(appImage, cwd) {
  return new Promise((ok, fail) => {
    const p = spawn(appImage, ['--appimage-extract'], { cwd, stdio: 'ignore', env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '' } });
    p.on('error', fail);
    p.on('exit', (code) => (code === 0 ? ok() : fail(new Error(`Unpacking the update failed (exit ${code})`))));
  });
}

// Downloads, verifies and swaps in the update. Returns the path to start after a restart.
async function installUpdate(info, { kind = installKind(), fetchImpl = fetch, onProgress = () => {}, extract = runExtract } = {}) {
  if (!kind.canInstall) throw new Error(kind.why);
  if (!info?.appImage) throw new Error('This release has no Linux AppImage.');
  if (!info.sums) throw new Error('This release has no SHA256SUMS file, so the download cannot be checked.');
  const base = kind.mode === 'folder' ? kind.target : kind.target;
  const stage = path.join(path.dirname(base), `.${path.basename(base)}-update`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
  try {
    onProgress({ step: 'download', done: 0, total: info.appImage.size });
    const sumsFile = path.join(stage, 'SHA256SUMS');
    await download(info.sums.url, sumsFile, { fetchImpl });
    const want = expectedHash(fs.readFileSync(sumsFile, 'utf8'), info.appImage.name);
    if (!want) throw new Error(`SHA256SUMS does not list ${info.appImage.name}.`);
    const file = path.join(stage, info.appImage.name);
    const got = await download(info.appImage.url, file, { fetchImpl, expectedSize: info.appImage.size, onProgress: (done, total) => onProgress({ step: 'download', done, total }) });
    if (got !== want) throw new Error('The download does not match its published checksum, so it was not installed.');
    fs.chmodSync(file, 0o755);
    onProgress({ step: 'install' });
    if (kind.mode === 'appimage') {
      const old = `${kind.target}.old`;
      fs.rmSync(old, { force: true });
      fs.renameSync(kind.target, old);
      try { fs.renameSync(file, kind.target); } catch (e) { fs.renameSync(old, kind.target); throw e; }
      fs.rmSync(stage, { recursive: true, force: true });
      return { relaunch: kind.target };
    }
    await extract(file, stage);
    const fresh = path.join(stage, 'squashfs-root');
    if (!fs.existsSync(path.join(fresh, kind.exe)) || !fs.existsSync(path.join(fresh, 'resources', 'app.asar'))) {
      throw new Error('The unpacked update is missing the app; nothing was changed.');
    }
    const old = `${kind.target}.old`;
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(kind.target, old);
    try { fs.renameSync(fresh, kind.target); } catch (e) { fs.renameSync(old, kind.target); throw e; }
    fs.rmSync(stage, { recursive: true, force: true });
    return { relaunch: path.join(kind.target, kind.exe) };
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

// The previous copy is kept until the next start, then removed.
function cleanupOld(kind = installKind()) {
  if (!kind.canInstall) return;
  fs.rmSync(`${kind.target}.old`, { recursive: true, force: true });
}

module.exports = { REPO, isNewer, checkForUpdate, installKind, installUpdate, expectedHash, cleanupOld, trustedAssetUrl };
