'use strict';
const { contextBridge, ipcRenderer } = require('electron');

if (process.platform === 'darwin') {
  window.addEventListener('DOMContentLoaded', () => {
    document.getElementById('appToolbar').style.paddingLeft = '84px';
    for (const id of ['windowMinimize', 'windowMaximize', 'windowClose']) {
      document.getElementById(id).style.display = 'none';
    }
  }, { once: true });
}

contextBridge.exposeInMainWorld('hermes', {
  windowAction: (action) => ipcRenderer.invoke('window:action', action),
  onWindowMaximized: (fn) => ipcRenderer.on('window:maximized', (_e, maximized) => fn(maximized)),
  getCfg: () => ipcRenderer.invoke('cfg:get'),
  setCfg: (c) => ipcRenderer.invoke('cfg:set', c),
  call: (name, ...args) => ipcRenderer.invoke('api', name, ...args),
  stream: (runId) => ipcRenderer.invoke('run:stream', runId),
  claude: (name, ...args) => ipcRenderer.invoke('claude', name, ...args),
  claudeStream: (runId) => ipcRenderer.invoke('claude:stream', runId),
  pickBg: () => ipcRenderer.invoke('bg:pick'),
  customBg: () => ipcRenderer.invoke('bg:custom'),
  connStart: () => ipcRenderer.invoke('conn:start'),
  connStop: () => ipcRenderer.invoke('conn:stop'),
  connState: () => ipcRenderer.invoke('conn:state'),
  hostedList: () => ipcRenderer.invoke('hosted:list'),
  hostedConnect: (app, alias) => ipcRenderer.invoke('hosted:connect', app, alias),
  hostedDisconnect: (app, alias) => ipcRenderer.invoke('hosted:disconnect', app, alias),
  goatLimit: () => ipcRenderer.invoke('limits:goat'),
  conn: (method, path, body) => ipcRenderer.invoke('conn:call', method, path, body),
  transcribe: (samples) => ipcRenderer.invoke('voice:transcribe', samples),
  onVoiceProgress: (fn) => ipcRenderer.on('voice:progress', (_e, p) => fn(p)),
  copy: (text) => navigator.clipboard.writeText(text),
  onRunEvent: (fn) => ipcRenderer.on('run:event', (_e, runId, ev) => fn(runId, ev)),
  updateStatus: () => ipcRenderer.invoke('update:status'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  updateRestart: () => ipcRenderer.invoke('update:restart'),
  updateOpen: () => ipcRenderer.invoke('update:open'),
  onUpdateProgress: (fn) => ipcRenderer.on('update:progress', (_e, p) => fn(p)),
});
