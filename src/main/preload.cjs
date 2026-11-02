'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('baixador', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),
  splitLinks: (text) => ipcRenderer.invoke('links:split', text),
  pickFolder: (current) => ipcRenderer.invoke('folder:pick', current),
  openFolder: (p) => ipcRenderer.invoke('folder:open', p),
  showFile: (p) => ipcRenderer.invoke('file:show', p),
  openLog: () => ipcRenderer.invoke('log:open'),
  getState: () => ipcRenderer.invoke('job:state'),
  start: (o) => ipcRenderer.invoke('job:start', o),
  retry: () => ipcRenderer.invoke('job:retry'),
  stop: () => ipcRenderer.invoke('job:stop'),
  reset: () => ipcRenderer.invoke('job:reset'),
  version: () => ipcRenderer.invoke('app:version'),
  onState: (fn) => {
    const h = (_e, s) => fn(s);
    ipcRenderer.on('state', h);
    return () => ipcRenderer.removeListener('state', h);
  },
});
