'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const u = require('../src/updater');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
// A fetch stand-in serving fixed bodies by URL.
function fakeFetch(routes) {
  return async (url) => {
    const body = routes[url];
    if (body === undefined) return new Response('nope', { status: 404 });
    if (typeof body === 'object' && !Buffer.isBuffer(body)) return Response.json(body);
    return new Response(body, { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)) } });
  };
}
const API = 'http://mock';
const release = (assets, tag = 'v0.3.0') => ({ tag_name: tag, body: 'Notes here', html_url: 'http://mock/rel', assets });

test('version comparison', () => {
  assert.ok(u.isNewer('0.2.0', '0.1.0'));
  assert.ok(u.isNewer('v1.0.0', '0.9.9'));
  assert.ok(!u.isNewer('0.1.0', '0.1.0'));
  assert.ok(!u.isNewer('0.1.0', '0.2.0'));
  assert.ok(u.isNewer('0.2.0', '0.2.0-beta.1'));
  assert.ok(!u.isNewer('0.2.0-beta.1', '0.2.0'));
  assert.ok(!u.isNewer('garbage', '0.1.0'));
});

test('checksum line lookup', () => {
  const h = 'a'.repeat(64);
  assert.strictEqual(u.expectedHash(`${h}  pxd-Hermes-0.3.0-x86_64.AppImage\n${'b'.repeat(64)} *other`, 'pxd-Hermes-0.3.0-x86_64.AppImage'), h);
  assert.strictEqual(u.expectedHash('junk', 'x'), null);
});

test('only this repository\'s GitHub release downloads are trusted', () => {
  const ok = 'https://github.com/joshpack/pxdHermes/releases/download/v0.3.0/pxd-Hermes-0.3.0-x86_64.AppImage';
  assert.ok(u.trustedAssetUrl(ok, 'https://api.github.com'));
  assert.ok(!u.trustedAssetUrl('https://evil.example/pxd.AppImage', 'https://api.github.com'));
  assert.ok(!u.trustedAssetUrl('https://github.com/someone/else/releases/download/v1/x.AppImage', 'https://api.github.com'));
  assert.ok(!u.trustedAssetUrl(ok.replace('https', 'http'), 'https://api.github.com'));
});

test('check finds a newer release, its AppImage and checksums', async () => {
  const f = fakeFetch({ [`${API}/repos/joshpack/pxdHermes/releases/latest`]: release([
    { name: 'pxd-Hermes-0.3.0-x64.pacman', browser_download_url: 'http://mock/p' },
    { name: 'pxd-Hermes-0.3.0-x86_64.AppImage', browser_download_url: 'http://mock/a', size: 10 },
    { name: 'SHA256SUMS', browser_download_url: 'http://mock/s' }]) });
  const r = await u.checkForUpdate({ currentVersion: '0.2.0', apiBase: API, fetchImpl: f, arch: 'x64' });
  assert.strictEqual(r.available, true);
  assert.strictEqual(r.version, '0.3.0');
  assert.strictEqual(r.appImage.url, 'http://mock/a');
  assert.strictEqual(r.sums.url, 'http://mock/s');
  assert.strictEqual(r.notes, 'Notes here');
  const same = await u.checkForUpdate({ currentVersion: '0.3.0', apiBase: API, fetchImpl: f });
  assert.strictEqual(same.available, false);
  const none = await u.checkForUpdate({ currentVersion: '0.3.0', apiBase: API, fetchImpl: fakeFetch({}) });
  assert.strictEqual(none.available, false);
  assert.match(none.reason, /No published release/);
});

function fakeInstall() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pxd-upd-'));
  const dir = path.join(root, 'pxdHermes');
  fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'pxd-hermes'), 'old exe');
  fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), 'old app');
  return { root, dir };
}
// Stands in for `AppImage --appimage-extract`: writes squashfs-root with the new app.
const fakeExtract = async (_file, cwd) => {
  const out = path.join(cwd, 'squashfs-root');
  fs.mkdirSync(path.join(out, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(out, 'pxd-hermes'), 'new exe');
  fs.writeFileSync(path.join(out, 'resources', 'app.asar'), 'new app');
};
const info = (sums) => ({ available: true, version: '0.3.0', appImage: { name: 'pxd-Hermes-0.3.0-x86_64.AppImage', url: 'http://mock/a', size: 9 }, sums: { name: 'SHA256SUMS', url: 'http://mock/s' }, _sums: sums });

test('folder install: verified download is swapped in, old copy kept until cleanup', async () => {
  const { root, dir } = fakeInstall();
  const img = Buffer.from('appimage!');
  const f = fakeFetch({ 'http://mock/a': img, 'http://mock/s': `${sha(img)}  pxd-Hermes-0.3.0-x86_64.AppImage\n` });
  const steps = [];
  const kind = { canInstall: true, mode: 'folder', target: dir, exe: 'pxd-hermes' };
  const res = await u.installUpdate(info(), { kind, fetchImpl: f, extract: fakeExtract, onProgress: (p) => steps.push(p.step) });
  assert.strictEqual(res.relaunch, path.join(dir, 'pxd-hermes'));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'resources', 'app.asar'), 'utf8'), 'new app');
  assert.strictEqual(fs.readFileSync(path.join(`${dir}.old`, 'resources', 'app.asar'), 'utf8'), 'old app');
  assert.ok(!fs.existsSync(path.join(root, '.pxdHermes-update')), 'staging folder removed');
  assert.ok(steps.includes('download') && steps.includes('install'));
  u.cleanupOld(kind);
  assert.ok(!fs.existsSync(`${dir}.old`));
  fs.rmSync(root, { recursive: true, force: true });
});

test('checksum mismatch or missing checksums leaves the install untouched', async () => {
  const { root, dir } = fakeInstall();
  const kind = { canInstall: true, mode: 'folder', target: dir, exe: 'pxd-hermes' };
  const bad = fakeFetch({ 'http://mock/a': Buffer.from('tampered'), 'http://mock/s': `${'0'.repeat(64)}  pxd-Hermes-0.3.0-x86_64.AppImage\n` });
  await assert.rejects(u.installUpdate(info(), { kind, fetchImpl: bad, extract: fakeExtract }), /checksum/);
  await assert.rejects(u.installUpdate({ ...info(), sums: null }, { kind, fetchImpl: bad, extract: fakeExtract }), /SHA256SUMS/);
  const unlisted = fakeFetch({ 'http://mock/a': Buffer.from('x'), 'http://mock/s': `${'0'.repeat(64)}  something-else\n` });
  await assert.rejects(u.installUpdate(info(), { kind, fetchImpl: unlisted, extract: fakeExtract }), /does not list/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'resources', 'app.asar'), 'utf8'), 'old app');
  assert.ok(!fs.existsSync(`${dir}.old`));
  assert.ok(!fs.existsSync(path.join(root, '.pxdHermes-update')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('a broken unpack changes nothing', async () => {
  const { root, dir } = fakeInstall();
  const img = Buffer.from('appimage!');
  const f = fakeFetch({ 'http://mock/a': img, 'http://mock/s': `${sha(img)}  pxd-Hermes-0.3.0-x86_64.AppImage\n` });
  const kind = { canInstall: true, mode: 'folder', target: dir, exe: 'pxd-hermes' };
  await assert.rejects(u.installUpdate(info(), { kind, fetchImpl: f, extract: async () => {} }), /missing the app/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'pxd-hermes'), 'utf8'), 'old exe');
  fs.rmSync(root, { recursive: true, force: true });
});

test('AppImage-file install replaces the file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pxd-upd-'));
  const file = path.join(root, 'pxd-Hermes.AppImage');
  fs.writeFileSync(file, 'old');
  const img = Buffer.from('new appimage');
  const f = fakeFetch({ 'http://mock/a': img, 'http://mock/s': `${sha(img)}  pxd-Hermes-0.3.0-x86_64.AppImage\n` });
  const res = await u.installUpdate(info(), { kind: { canInstall: true, mode: 'appimage', target: file }, fetchImpl: f });
  assert.strictEqual(res.relaunch, file);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'new appimage');
  assert.ok(fs.statSync(file).mode & 0o100, 'executable');
  fs.rmSync(root, { recursive: true, force: true });
});

test('install kind: only writable Linux AppImage installs update in place', () => {
  assert.strictEqual(u.installKind({ platform: 'win32', env: {} }).canInstall, false);
  const { root, dir } = fakeInstall();
  const k = u.installKind({ platform: 'linux', env: {}, execPath: path.join(dir, 'pxd-hermes') });
  assert.deepStrictEqual(k, { canInstall: true, mode: 'folder', target: dir, exe: 'pxd-hermes' });
  assert.strictEqual(u.installKind({ platform: 'linux', env: {}, execPath: '/usr/bin/node' }).canInstall, false);
  fs.rmSync(root, { recursive: true, force: true });
});
