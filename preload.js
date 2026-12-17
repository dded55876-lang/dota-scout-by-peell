'use strict';
const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('scout', {
  getStatus: () => ipcRenderer.invoke('scout:status'),
  openOverlay: () => ipcRenderer.invoke('scout:overlay'),
  installGsi: () => ipcRenderer.invoke('scout:install-gsi'),
  getAutostart: () => ipcRenderer.invoke('scout:autostart:get'),
  setAutostart: enabled => ipcRenderer.invoke('scout:autostart:set', enabled)
});
