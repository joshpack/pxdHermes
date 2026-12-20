'use strict';
const { app, BrowserWindow, dialog, ipcMain, safeStorage, screen, shell } = require('electron');
const { spawnSync } = require('node:child_process');
const fs = require('fs');
const path = require('path');
const { api, streamRun } = require('./api');
const { Connections, withSshDefaults } = require('./connections');
const updater = require('./updater');
const { MIN_SIZE, restoreWindow, trackWindow, windowBackend, ozoneArguments } = require('./window-placement');

// Native Wayland does not let clients restore global window coordinates. Use
// XWayland when present, unless the user explicitly selected another backend.
const { ozone, display, x11Args } = ozoneArguments(process.argv.slice(1), process.env);
const { forceX11, canPosition } = windowBackend(process.platform, { ...process.env, DISPLAY: display }, ozone);

const conns = new Connections();
// Test runs get a throwaway profile so they never touch the user's settings, storage or caches.
if (process.env.PXD_HERMES_TEST_CFG) app.setPath('userData', fs.mkdtempSync(path.join(require('os').tmpdir(), 'pxd-hermes-test-')));

const cfgFile = () => path.join(app.getPath('userData'), 'settings.json');
const SECRET_KEYS = ['apiKey', 'cfClientSecret'];

// Secrets are only written to disk encrypted by the OS (DPAPI, macOS Keychain, or a Linux keyring).
// On Linux without a keyring Electron falls back to "basic_text", which is not real protection.
function canEncrypt() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false;
  return true;
}
let secretsNotSaved = false;

function loadCfg() {
  // Test hook: a plain JSON settings file, never written back.
  if (process.env.PXD_HERMES_TEST_CFG) console.error('pxd Hermes: using test settings');
  if (process.env.PXD_HERMES_TEST_CFG) return JSON.parse(fs.readFileSync(process.env.PXD_HERMES_TEST_CFG, 'utf8'));
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    for (const k of SECRET_KEYS) {
      if (raw[k] && canEncrypt()) {
        try { raw[k] = safeStorage.decryptString(Buffer.from(raw[k], 'base64')); } catch { raw[k] = ''; }
      } else if (raw[k]) raw[k] = ''; // never trust a secret we cannot decrypt
    }
    return { baseUrl: '', apiKey: '', cfClientId: '', cfClientSecret: '', ...raw };
  } catch (e) {
    console.error('pxd Hermes: could not read settings:', e.message);
    return { baseUrl: '', apiKey: '', cfClientId: '', cfClientSecret: '' };
  }
}

function saveCfg(cfg) {
  if (process.env.PXD_HERMES_TEST_CFG) return;
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (!out[k]) continue;
    if (canEncrypt()) out[k] = safeStorage.encryptString(out[k]).toString('base64');
    else { delete out[k]; secretsNotSaved = true; } // kept in memory for this session only
  }
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(out, null, 2));
}

let cfg;
let win;
let saveWindowPlacement;
const streams = new Map();

function createWindow() {
  const placementFile = path.join(app.getPath('userData'), 'window-placement.json');
  const primary = screen.getPrimaryDisplay();
  const workAreas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const bounds = restoreWindow(placementFile, workAreas, canPosition);
  win = new BrowserWindow({
    ...bounds, minWidth: Math.min(MIN_SIZE.width, bounds.width), minHeight: Math.min(MIN_SIZE.height, bounds.height),
    title: 'pxd Hermes', icon: path.join(__dirname, 'icon.png'), backgroundColor: '#1f1e1d', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  saveWindowPlacement = trackWindow(win, placementFile, { canPosition });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function canOpenX11() {
  // DISPLAY can be stale or unauthenticated. Stay on Wayland unless an X11
  // client can actually connect using the same desktop session credentials.
  for (const [command, args] of [['xdpyinfo', []], ['xset', ['q']]]) {
    const result = spawnSync(command, args, {
      env: { ...process.env, DISPLAY: display }, stdio: 'ignore', timeout: 1000,
    });
    if (result.status === 0) return true;
  }
  return false;
}

app.whenReady().then(() => {
  if (forceX11 && canOpenX11()) {
    // Chromium selects Ozone before the app can append command-line switches.
    const execPath = app.isPackaged && process.env.APPIMAGE ? process.env.APPIMAGE : process.execPath;
    if (app.relaunch({ execPath, args: x11Args }) !== false) {
      app.exit(0);
      return;
    }
  }
  cfg = loadCfg();
  // One-time import of connection settings from a JSON file (deleted after reading).
  if (process.env.PXD_HERMES_IMPORT) {
    try {
      cfg = { ...cfg, ...JSON.parse(fs.readFileSync(process.env.PXD_HERMES_IMPORT, 'utf8')) };
      saveCfg(cfg);
    } finally { fs.rmSync(process.env.PXD_HERMES_IMPORT, { force: true }); }
  }
  ipcMain.handle('cfg:get', () => ({ ...withSshDefaults(cfg), secretsNotSaved, apiKey: cfg.apiKey ? '••••' : '', cfClientSecret: cfg.cfClientSecret ? '••••' : '' }));
  ipcMain.handle('cfg:set', (_e, next) => {
    for (const k of SECRET_KEYS) if (next[k] === '••••') next[k] = cfg[k];
    cfg = { ...cfg, ...next };
    saveCfg(cfg);
    return true;
  });
  // Background image: a chosen file is copied into the app's own folder and handed to the page as a data URL.
  const customBg = () => fs.readdirSync(app.getPath('userData')).find((f) => f.startsWith('custom-bg.'));
  const asDataUrl = (file) => {
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[ext] || 'image/png';
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  };
  ipcMain.handle('bg:custom', () => { const f = customBg(); return f ? asDataUrl(path.join(app.getPath('userData'), f)) : null; });
  ipcMain.handle('bg:pick', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: 'Choose a background image', properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'svg'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const src = res.filePaths[0];
    const old = customBg(); if (old) fs.rmSync(path.join(app.getPath('userData'), old), { force: true });
    const dest = path.join(app.getPath('userData'), `custom-bg${path.extname(src).toLowerCase()}`);
    fs.copyFileSync(src, dest);
    return asDataUrl(dest);
  });
  ipcMain.handle('conn:start', () => conns.start(withSshDefaults(cfg)));
  ipcMain.handle('conn:stop', () => conns.stop());
  ipcMain.handle('conn:state', () => ({ status: conns.state.status, error: conns.state.error }));
  ipcMain.handle('hosted:list', () => conns.hostedList(withSshDefaults(cfg)));
  ipcMain.handle('hosted:connect', (_e, app, alias) => conns.hostedConnect(withSshDefaults(cfg), app, alias, (url) => { if (/^https:\/\//.test(url)) void shell.openExternal(url).catch(() => {}); }));
  ipcMain.handle('hosted:disconnect', (_e, app, alias) => conns.hostedDisconnect(withSshDefaults(cfg), app, alias));
  ipcMain.handle('limits:goat', () => conns.goatLimit(withSshDefaults(cfg)).catch(() => null));
  ipcMain.handle('conn:call', (_e, method, p, body) => conns.call(method, p, body));
  ipcMain.handle('api', async (_e, name, ...args) => {
    if (!api[name]) throw new Error(`unknown call ${name}`);
    return api[name](cfg, ...args);
  });
  ipcMain.handle('run:stream', (e, runId) => {
    const ctl = new AbortController();
    streams.set(runId, ctl);
    const send = (ev) => { if (!e.sender.isDestroyed()) e.sender.send('run:event', runId, ev); };
    streamRun(cfg, runId, send, ctl.signal)
      .catch((err) => { if (err.name !== 'AbortError') send({ event: 'client.error', error: err.message }); })
      .finally(() => { streams.delete(runId); send({ event: 'client.closed' }); });
    return true;
  });
  // ---- self-update from GitHub Releases (see updater.js) ----
  // Tests may point the check at a local mock; a normal run always asks api.github.com.
  const updateApi = process.env.PXD_HERMES_TEST_CFG && process.env.PXD_HERMES_UPDATE_API ? process.env.PXD_HERMES_UPDATE_API : undefined;
  const updateKind = () => (process.env.PXD_HERMES_TEST_CFG ? { canInstall: false, why: 'Test run.' } : updater.installKind());
  let lastUpdate = null; let relaunchPath = null;
  ipcMain.handle('update:status', () => ({ currentVersion: app.getVersion(), ...updateKind(), autoCheck: cfg.autoUpdateCheck !== false, last: lastUpdate }));
  ipcMain.handle('update:check', async () => {
    lastUpdate = await updater.checkForUpdate({ currentVersion: app.getVersion(), ...(updateApi ? { apiBase: updateApi } : {}) });
    return { ...lastUpdate, ...updateKind() };
  });
  ipcMain.handle('update:install', async (e) => {
    if (!lastUpdate?.available) throw new Error('No update to install.');
    const send = (p) => { if (!e.sender.isDestroyed()) e.sender.send('update:progress', p); };
    const res = await updater.installUpdate(lastUpdate, { kind: updateKind(), onProgress: send });
    relaunchPath = res.relaunch;
    return true;
  });
  ipcMain.handle('update:restart', async () => {
    if (!relaunchPath) return false;
    for (const c of streams.values()) c.abort();
    await conns.stop();
    saveWindowPlacement();
    app.relaunch({ execPath: relaunchPath, args: process.argv.slice(1).filter((a) => !a.startsWith('--remote-debugging-port')) });
    app.exit(0);
    return true;
  });
  ipcMain.handle('update:open', () => {
    const url = lastUpdate?.pageUrl || `https://github.com/${updater.REPO}/releases`;
    if (/^https:\/\/github\.com\//.test(url) || updateApi) shell.openExternal(url);
    return true;
  });
  setTimeout(() => { try { if (!process.env.PXD_HERMES_TEST_CFG) updater.cleanupOld(); } catch { /* next start */ } }, 15000);
  createWindow();
});

app.on('window-all-closed', async () => { for (const c of streams.values()) c.abort(); await conns.stop(); app.quit(); });
