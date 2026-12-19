'use strict';
const { app, BrowserWindow, ipcMain, safeStorage, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { api, streamRun } = require('./api');

const cfgFile = () => path.join(app.getPath('userData'), 'settings.json');
const SECRET_KEYS = ['apiKey', 'cfClientSecret'];

function loadCfg() {
  // Test hook: a plain JSON settings file, never written back.
  if (process.env.PXD_HERMES_TEST_CFG) return JSON.parse(fs.readFileSync(process.env.PXD_HERMES_TEST_CFG, 'utf8'));
  try {
    const raw = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    for (const k of SECRET_KEYS) {
      if (raw[k] && safeStorage.isEncryptionAvailable()) {
        raw[k] = safeStorage.decryptString(Buffer.from(raw[k], 'base64'));
      }
    }
    return { baseUrl: '', apiKey: '', cfClientId: '', cfClientSecret: '', ...raw };
  } catch {
    return { baseUrl: '', apiKey: '', cfClientId: '', cfClientSecret: '' };
  }
}

function saveCfg(cfg) {
  if (process.env.PXD_HERMES_TEST_CFG) return;
  const out = { ...cfg };
  for (const k of SECRET_KEYS) {
    if (out[k] && safeStorage.isEncryptionAvailable()) {
      out[k] = safeStorage.encryptString(out[k]).toString('base64');
    }
  }
  fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
  fs.writeFileSync(cfgFile(), JSON.stringify(out, null, 2));
}

let cfg;
let win;
const streams = new Map();

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 800, minWidth: 760, minHeight: 500,
    title: 'pxd Hermes', backgroundColor: '#14161a', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  cfg = loadCfg();
  // One-time import of connection settings from a JSON file (deleted after reading).
  if (process.env.PXD_HERMES_IMPORT) {
    try {
      cfg = { ...cfg, ...JSON.parse(fs.readFileSync(process.env.PXD_HERMES_IMPORT, 'utf8')) };
      saveCfg(cfg);
    } finally { fs.rmSync(process.env.PXD_HERMES_IMPORT, { force: true }); }
  }
  ipcMain.handle('cfg:get', () => ({ ...cfg, apiKey: cfg.apiKey ? '••••' : '', cfClientSecret: cfg.cfClientSecret ? '••••' : '' }));
  ipcMain.handle('cfg:set', (_e, next) => {
    for (const k of SECRET_KEYS) if (next[k] === '••••') next[k] = cfg[k];
    cfg = { ...cfg, ...next };
    saveCfg(cfg);
    return true;
  });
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
  createWindow();
});

app.on('window-all-closed', () => { for (const c of streams.values()) c.abort(); app.quit(); });
