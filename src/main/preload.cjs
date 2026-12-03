'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (fn) => {
  const h = (_e, v) => fn(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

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
  fromScratch: () => ipcRenderer.invoke('job:fromScratch'),
  version: () => ipcRenderer.invoke('app:version'),
  i18n: () => ipcRenderer.invoke('i18n:get'),
  setLang: (code) => ipcRenderer.invoke('lang:set', code),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: (file) => ipcRenderer.invoke('update:install', file),
  onUpdateProgress: listen('update-progress'),
  info: () => ipcRenderer.invoke('app:info'),
  login: (site) => ipcRenderer.invoke('account:login', site),
  logout: (site) => ipcRenderer.invoke('account:logout', site),
  igCollections: () => ipcRenderer.invoke('ig:collections'),
  historyList: (q) => ipcRenderer.invoke('history:list', q),
  historyRemove: (key) => ipcRenderer.invoke('history:remove', key),
  historyClear: () => ipcRenderer.invoke('history:clear'),
  setMcp: (on) => ipcRenderer.invoke('mcp:set', on),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  onState: listen('state'),
  onInfo: listen('info'),
});
