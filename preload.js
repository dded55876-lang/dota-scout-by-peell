'use strict';
const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('scout', {
  getStatus: () => ipcRenderer.invoke('scout:status'),
  runDiagnostics: () => ipcRenderer.invoke('scout:diagnostics:run'),
  saveDiagnostics: () => ipcRenderer.invoke('scout:diagnostics:save'),
  openOverlay: () => ipcRenderer.invoke('scout:overlay'),
  installGsi: () => ipcRenderer.invoke('scout:install-gsi'),
  getAutostart: () => ipcRenderer.invoke('scout:autostart:get'),
  setAutostart: enabled => ipcRenderer.invoke('scout:autostart:set', enabled),
  openReleases: () => ipcRenderer.invoke('scout:open-releases'),
  setOverlayPreferences: preferences => ipcRenderer.invoke('scout:overlay:preferences', preferences)
});
