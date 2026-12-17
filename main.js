'use strict';
const {app, BrowserWindow, ipcMain, dialog, shell, session} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const {start} = require('./server');

let main = null;
let overlay = null;
let service = null;

function guard(win) {
  const wc = win.webContents;
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-redirect', event => event.preventDefault());
  wc.setWindowOpenHandler(({url}) => {
    if (/^https:\/\/www\.opendota\.com\/(?:matches\/[1-9]\d{0,19})?$/.test(url)) {
      void shell.openExternal(url).catch(() => {});
    }
    return {action:'deny'};
  });
}

function requireMain(event) {
  if (!main || main.isDestroyed() || event.sender !== main.webContents ||
      event.senderFrame?.url !== service.origin + '/') {
    throw new Error('Unexpected IPC sender');
  }
}

async function openMain() {
  main = new BrowserWindow({
    width:1100,
    height:850,
    minWidth:400,
    minHeight:480,
    autoHideMenuBar:true,
    title:'Dota Scout',
    backgroundColor:'#101318',
    webPreferences:{
      preload:path.join(__dirname,'preload.js'),
      contextIsolation:true,
      sandbox:true,
      nodeIntegration:false
    }
  });
  guard(main);
  main.on('close', () => {
    if (overlay && !overlay.isDestroyed()) overlay.close();
  });
  main.on('closed', () => { main = null; });
  await main.loadURL(service.origin + '/');
}

ipcMain.handle('scout:overlay', async event => {
  requireMain(event);
  if (overlay && !overlay.isDestroyed()) {
    overlay.showInactive();
    return true;
  }
  const win = new BrowserWindow({
    width:350,
    height:330,
    minWidth:295,
    minHeight:260,
    title:'Dota Scout Live',
    show:false,
    alwaysOnTop:true,
    skipTaskbar:true,
    autoHideMenuBar:true,
    backgroundColor:'#101318',
    webPreferences:{
      contextIsolation:true,
      sandbox:true,
      nodeIntegration:false,
      backgroundThrottling:false
    }
  });
  overlay = win;
  guard(win);
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen:true});
  win.on('closed', () => { if (overlay === win) overlay = null; });
  try {
    await win.loadURL(service.origin + '/?overlay=1');
    if (!win.isDestroyed()) win.showInactive();
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  }
  return true;
});

ipcMain.handle('scout:install-gsi', async event => {
  requireMain(event);
  const programFiles = process.env['ProgramFiles(x86)'] || process.env.ProgramFiles || app.getPath('home');
  const defaultPath = path.join(
    programFiles,
    'Steam',
    'steamapps',
    'common',
    'dota 2 beta'
  );
  const {canceled, filePaths} = await dialog.showOpenDialog(main, {
    title:'Выбери корневую папку Dota 2',
    defaultPath,
    properties:['openDirectory']
  });
  if (canceled || !filePaths[0]) return false;

  const gameRoot = filePaths[0];
  const cfgRoot = path.join(gameRoot, 'game', 'dota', 'cfg');
  try {
    await fs.access(cfgRoot);
  } catch {
    throw new Error('В выбранной папке не найдена game\\dota\\cfg. Выбери корневую папку Dota 2.');
  }

  const targetDir = path.join(cfgRoot, 'gamestate_integration');
  const targetFile = path.join(targetDir, 'gamestate_integration_dota_scout.cfg');
  await fs.mkdir(targetDir, {recursive:true});
  try {
    await fs.copyFile(targetFile, targetFile + '.bak');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await fs.writeFile(targetFile, service.cfg, {encoding:'utf8', mode:0o600});
  return true;
});

ipcMain.handle('scout:autostart:get', event => {
  requireMain(event);
  return app.getLoginItemSettings().openAtLogin === true;
});

ipcMain.handle('scout:autostart:set', (event, enabled) => {
  requireMain(event);
  if (typeof enabled !== 'boolean') throw new Error('Invalid autostart value');
  app.setLoginItemSettings({openAtLogin:enabled, path:process.execPath});
  return app.getLoginItemSettings().openAtLogin === true;
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('local.dotascout.desktop');
  app.on('second-instance', () => {
    if (main && !main.isDestroyed()) {
      if (main.isMinimized()) main.restore();
      main.focus();
    }
  });

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    service = await start(path.join(__dirname,'index.html'), app.getPath('userData'));
    await openMain();
  }).catch(error => {
    dialog.showErrorBox(
      'Dota Scout',
      'Не удалось запустить приложение.\n' +
      (error.code === 'EADDRINUSE'
        ? 'Локальный порт 32123 занят. Закрой другой экземпляр Dota Scout.'
        : error.message)
    );
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    if (service) service.close();
  });
}
