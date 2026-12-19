'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hermes', {
  getCfg: () => ipcRenderer.invoke('cfg:get'),
  setCfg: (c) => ipcRenderer.invoke('cfg:set', c),
  call: (name, ...args) => ipcRenderer.invoke('api', name, ...args),
  stream: (runId) => ipcRenderer.invoke('run:stream', runId),
  pickBg: () => ipcRenderer.invoke('bg:pick'),
  customBg: () => ipcRenderer.invoke('bg:custom'),
  onRunEvent: (fn) => ipcRenderer.on('run:event', (_e, runId, ev) => fn(runId, ev)),
});
