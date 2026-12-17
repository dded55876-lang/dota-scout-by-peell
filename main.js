'use strict';
const {app, BrowserWindow, ipcMain, dialog, shell, session, globalShortcut} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const {start} = require('./server');

let main = null, overlay = null, service = null;
let overlayPrefs = {width:370,opacity:0.92};
let gsiStatus = {installed:false, detected:false, gameRoot:null, message:'Поиск Dota 2…'};

function guard(win) {
  const wc = win.webContents;
  wc.on('will-navigate', event => event.preventDefault());
  wc.on('will-redirect', event => event.preventDefault());
  wc.setWindowOpenHandler(({url}) => {
    if (/^https:\/\/www\.opendota\.com\/(?:matches\/[1-9]\d{0,19})?$/.test(url)) void shell.openExternal(url).catch(() => {});
    return {action:'deny'};
  });
}
function requireMain(event) {
  if (!main || main.isDestroyed() || event.sender !== main.webContents || event.senderFrame?.url !== service.origin + '/') throw new Error('Unexpected IPC sender');
}
function parseSteamPaths(vdf) {
  const paths = [], re = /"path"\s*"((?:[^"\\]|\\.)*)"/gi;
  let match;
  while ((match = re.exec(vdf))) paths.push(match[1].replace(/\\\\/g, '\\'));
  return paths;
}
function registrySteamPath() {
  if (process.platform !== 'win32') return null;
  for (const key of ['HKCU\\Software\\Valve\\Steam','HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam','HKLM\\SOFTWARE\\Valve\\Steam']) {
    try {
      const out = execFileSync('reg.exe',['query',key,'/v','SteamPath'],{encoding:'utf8',windowsHide:true,timeout:2500});
      const line = out.split(/\r?\n/).find(x => /SteamPath\s+REG_SZ/i.test(x));
      if (line) return line.replace(/^.*?REG_SZ\s+/i,'').trim().replace(/\//g,path.sep);
    } catch {}
  }
  return null;
}
async function validDotaRoot(root) {
  try { return (await fs.stat(path.join(root,'game','dota','cfg'))).isDirectory(); }
  catch { return false; }
}
async function findDotaRoot() {
  const env = process.env;
  const roots = [registrySteamPath(),
    env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'],'Steam'),
    env.ProgramFiles && path.join(env.ProgramFiles,'Steam'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs','Steam'),
    path.join(os.homedir(),'.steam','steam'),path.join(os.homedir(),'.local','share','Steam')].filter(Boolean);
  const libraries = new Set(roots.map(root => path.join(path.resolve(root),'steamapps')));
  for (const root of roots) {
    try {
      const vdf = await fs.readFile(path.join(root,'steamapps','libraryfolders.vdf'),'utf8');
      for (const library of parseSteamPaths(vdf)) libraries.add(path.join(library,'steamapps'));
    } catch {}
  }
  try {
    const saved = JSON.parse(await fs.readFile(path.join(app.getPath('userData'),'dota-path.json'),'utf8'));
    if (typeof saved.gameRoot === 'string' && await validDotaRoot(path.resolve(saved.gameRoot))) return path.resolve(saved.gameRoot);
  } catch {}
  for (const steamapps of libraries) {
    try {
      await fs.access(path.join(steamapps,'appmanifest_570.acf'));
      const gameRoot = path.join(steamapps,'common','dota 2 beta');
      if (await validDotaRoot(gameRoot)) return gameRoot;
    } catch {}
  }
  return null;
}
async function writeGsi(gameRoot) {
  if (!(await validDotaRoot(gameRoot))) throw new Error('Не найдена папка game\\dota\\cfg. Выбери корневую папку Dota 2, а не steamapps или папку game.');
  const targetDir = path.join(gameRoot,'game','dota','cfg','gamestate_integration');
  const targetFile = path.join(targetDir,'gamestate_integration_dota_scout.cfg');
  await fs.mkdir(targetDir,{recursive:true});
  try {
    const existing = await fs.readFile(targetFile,'utf8');
    if (existing === service.cfg) return targetFile;
    await fs.copyFile(targetFile,targetFile+'.bak');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  try {
    await fs.writeFile(targetFile,service.cfg,{encoding:'utf8',mode:0o600});
  } catch (error) {
    if (!['EACCES','EPERM'].includes(error.code) || process.platform !== 'win32') throw error;
    const targetDir64 = Buffer.from(targetDir,'utf8').toString('base64');
    const targetFile64 = Buffer.from(targetFile,'utf8').toString('base64');
    const config64 = Buffer.from(service.cfg,'utf8').toString('base64');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$targetDir = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + targetDir64 + "'))",
      "$targetFile = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + targetFile64 + "'))",
      "$config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + config64 + "'))",
      "New-Item -ItemType Directory -Force -Path $targetDir | Out-Null",
      "if (Test-Path -LiteralPath $targetFile) { Copy-Item -LiteralPath $targetFile -Destination ($targetFile + '.bak') -Force }",
      "[IO.File]::WriteAllText($targetFile,$config,(New-Object System.Text.UTF8Encoding($false)))"
    ].join('\r\n');
    const encoded = Buffer.from(script,'utf16le').toString('base64');
    try {
      execFileSync('powershell.exe',['-NoProfile','-Command',"Start-Process -FilePath powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile -EncodedCommand " + encoded + "'"],{windowsHide:false,timeout:120000});
    } catch {
      throw new Error('Для записи в защищённую папку Dota 2 Windows запросит подтверждение UAC. Подтверди его и повтори установку.');
    }
  }
  const check = await fs.readFile(targetFile,'utf8');
  if (check !== service.cfg) throw new Error('Проверка установленного GSI-конфига не пройдена.');
  return targetFile;
}
async function installAt(gameRoot) {
  const root = path.resolve(gameRoot);
  const target = await writeGsi(root);
  await fs.mkdir(app.getPath('userData'),{recursive:true});
  await fs.writeFile(path.join(app.getPath('userData'),'dota-path.json'),JSON.stringify({gameRoot:root},null,2),'utf8');
  gsiStatus = {installed:true,detected:true,gameRoot:root,target,message:'Dota 2 найдена. GSI-конфигурация установлена.'};
  return target;
}
async function autoInstallGsi() {
  const root = await findDotaRoot();
  if (!root) { gsiStatus = {installed:false,detected:false,gameRoot:null,message:'Dota 2 не найдена автоматически. Проверь Steam и выбери папку вручную.'}; return; }
  try { await installAt(root); }
  catch (error) { gsiStatus = {installed:false,detected:true,gameRoot:root,message:'Dota 2 найдена, но GSI не установлен: '+error.message}; }
}

function probe(url, secure = false, timeout = 5000) {
  return new Promise(resolve => {
    const client = secure ? https : http;
    const request = client.get(url, {timeout, headers:{'User-Agent':'DotaScout-Diagnostics'}}, response => {
      response.resume();
      resolve({ok:response.statusCode >= 200 && response.statusCode < 400, status:response.statusCode});
    });
    request.on('timeout',()=>request.destroy(new Error('timeout')));
    request.on('error',error=>resolve({ok:false,error:error.message}));
  });
}
async function runDiagnostics() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({name, status:ok?'OK':'ОШИБКА', ok, detail});
  add('Приложение', true, 'Dota Scout запущен; Electron '+process.versions.electron+' / Node '+process.versions.node);
  add('Платформа', process.platform==='win32', process.platform+' · '+process.arch);
  let root = gsiStatus.gameRoot;
  if (!root || !(await validDotaRoot(root))) root = await findDotaRoot();
  add('Обнаружение Dota 2', !!root, root || 'Папка игры не найдена в библиотеках Steam.');
  if (root) {
    const cfgPath = path.join(root,'game','dota','cfg','gamestate_integration','gamestate_integration_dota_scout.cfg');
    try {
      const cfg = await fs.readFile(cfgPath,'utf8');
      add('GSI-конфигурация', cfg===service.cfg, cfg===service.cfg ? cfgPath+' · содержимое совпадает' : cfgPath+' · содержимое отличается от текущей конфигурации');
    } catch (error) {
      add('GSI-конфигурация', false, error.code==='ENOENT'?'Файл GSI не найден: '+cfgPath:error.message);
    }
  } else add('GSI-конфигурация', false, 'Невозможно проверить: Dota 2 не обнаружена.');
  const local = await probe(service.origin+'/health');
  add('Локальный сервер', local.ok, local.ok?'HTTP '+local.status:'Нет ответа: '+(local.error||('HTTP '+local.status)));
  let liveInfo = null;
  if (local.ok) {
    try {
      const response = await new Promise((resolve,reject)=>{
        const req=http.get(service.origin+'/health',{timeout:3000},res=>{
          let body='';res.setEncoding('utf8');res.on('data',part=>body+=part);res.on('end',()=>resolve(JSON.parse(body)));
        });
        req.on('timeout',()=>req.destroy(new Error('timeout')));req.on('error',reject);
      });
      liveInfo=response;
      const age = Number.isFinite(response.gsiAgeMs) ? Math.round(response.gsiAgeMs/1000)+' сек. назад' : 'сигналов ещё не было';
      add('Связь с Dota 2 (GSI)', response.gsiReceived===true, response.gsiReceived ? 'Последний пакет: '+age+(response.gsiPlaying?' · матч активен':' · активный матч не определён') : 'GSI-пакеты от игры ещё не поступали. Проверь параметр запуска Steam -gamestateintegration и перезапусти Dota 2.');
    } catch(error) { add('Связь с Dota 2 (GSI)',false,'Не удалось прочитать состояние: '+error.message); }
  } else add('Связь с Dota 2 (GSI)',false,'Локальный сервер недоступен.');
  const api = await probe('https://api.opendota.com/api/heroes',true,7000);
  add('OpenDota API',api.ok,api.ok?'API отвечает: HTTP '+api.status:'Нет ответа: '+(api.error||('HTTP '+api.status)));
  const report = {
    generatedAt:new Date().toISOString(),
    app:{name:'Dota Scout',version:app.getVersion(),electron:process.versions.electron,node:process.versions.node,platform:process.platform,arch:process.arch},
    gameRoot:root||null,
    gsiStatus,
    server:liveInfo,
    checks
  };
  await fs.mkdir(app.getPath('userData'),{recursive:true});
  await fs.appendFile(path.join(app.getPath('userData'),'diagnostics.log'),
    '['+report.generatedAt+'] '+checks.map(c=>c.name+': '+c.status+' — '+c.detail).join(' | ')+'\n','utf8');
  return report;
}
async function saveDiagnostics(event) {
  requireMain(event);
  const report = await runDiagnostics();
  const result = await dialog.showSaveDialog(main,{
    title:'Сохранить отчёт Dota Scout',
    defaultPath:path.join(app.getPath('documents'),'DotaScout-diagnostics-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json'),
    filters:[{name:'JSON отчёт',extensions:['json']}]
  });
  if (result.canceled || !result.filePath) return {saved:false};
  await fs.writeFile(result.filePath,JSON.stringify(report,null,2),'utf8');
  return {saved:true,filePath:result.filePath};
}
async function openMain() {
  main = new BrowserWindow({width:1100,height:850,minWidth:400,minHeight:480,autoHideMenuBar:true,title:'Dota Scout',backgroundColor:'#101318',
    webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,nodeIntegration:false}});
  guard(main);
  main.on('close',()=>{if(overlay&&!overlay.isDestroyed())overlay.close();});
  main.on('closed',()=>{main=null;});
  await main.loadURL(service.origin+'/');
}
ipcMain.handle('scout:status',event=>{requireMain(event);return gsiStatus;});
ipcMain.handle('scout:diagnostics:run',event=>{requireMain(event);return runDiagnostics();});
ipcMain.handle('scout:diagnostics:save',saveDiagnostics);
ipcMain.handle('scout:overlay',async event=>{
  requireMain(event);
  if(overlay&&!overlay.isDestroyed()){overlay.showInactive();return true;}
  const win=new BrowserWindow({width:overlayPrefs.width,height:360,minWidth:295,minHeight:260,title:'Dota Scout Live',show:false,frame:false,transparent:true,focusable:false,alwaysOnTop:true,skipTaskbar:true,autoHideMenuBar:true,backgroundColor:'#00000000',
    webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,backgroundThrottling:false}});
  overlay=win;guard(win);win.setAlwaysOnTop(true,'screen-saver');win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true});win.setIgnoreMouseEvents(true,{forward:true});win.setOpacity(overlayPrefs.opacity);
  win.on('closed',()=>{if(overlay===win)overlay=null;});
  try{await win.loadURL(service.origin+'/?overlay=1');if(!win.isDestroyed())win.showInactive();}
  catch(error){if(!win.isDestroyed())win.destroy();throw error;}
  return true;
});
ipcMain.handle('scout:install-gsi',async event=>{
  requireMain(event);
  let root=gsiStatus.gameRoot||await findDotaRoot();
  if(root){try{await installAt(root);return {installed:true,gameRoot:root,automatic:true};}catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}}
  const chosen=await dialog.showOpenDialog(main,{title:'Выбери корневую папку Dota 2',
    defaultPath:root||path.join(process.env['ProgramFiles(x86)']||process.env.ProgramFiles||app.getPath('home'),'Steam','steamapps','common','dota 2 beta'),
    properties:['openDirectory']});
  if(chosen.canceled||!chosen.filePaths[0])return {installed:false,canceled:true};
  const target=await installAt(chosen.filePaths[0]);
  return {installed:true,gameRoot:path.resolve(chosen.filePaths[0]),target,automatic:false};
});
ipcMain.handle('scout:overlay:preferences',async(event,preferences)=>{requireMain(event);if(!preferences||typeof preferences!=='object')throw new Error('Invalid overlay preferences');const width=Math.max(295,Math.min(620,Math.round(Number(preferences.width)||370)));const opacity=Math.max(0.55,Math.min(1,(Number(preferences.opacity)||92)/100));overlayPrefs={width,opacity};await fs.mkdir(app.getPath('userData'),{recursive:true});await fs.writeFile(path.join(app.getPath('userData'),'overlay-preferences.json'),JSON.stringify(overlayPrefs,null,2),'utf8');if(overlay&&!overlay.isDestroyed()){const [x,y]=overlay.getPosition();overlay.setBounds({x,y,width,height:overlay.getBounds().height});overlay.setOpacity(opacity);}return overlayPrefs;});
ipcMain.handle('scout:open-releases',event=>{requireMain(event);return shell.openExternal('https://github.com/dded55876-lang/dota-scout-by-peell/releases');});
ipcMain.handle('scout:autostart:get',event=>{requireMain(event);return app.getLoginItemSettings().openAtLogin===true;});
ipcMain.handle('scout:autostart:set',(event,enabled)=>{
  requireMain(event);if(typeof enabled!=='boolean')throw new Error('Invalid autostart value');
  app.setLoginItemSettings({openAtLogin:enabled,path:process.execPath});return app.getLoginItemSettings().openAtLogin===true;
});
if(!app.requestSingleInstanceLock())app.quit();
else{
  app.setAppUserModelId('local.dotascout.desktop');
  app.on('second-instance',()=>{if(main&&!main.isDestroyed()){if(main.isMinimized())main.restore();main.focus();}});
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));
    session.defaultSession.setPermissionCheckHandler(()=>false);
    try{const saved=JSON.parse(await fs.readFile(path.join(app.getPath('userData'),'overlay-preferences.json'),'utf8'));overlayPrefs={width:Math.max(295,Math.min(620,Math.round(Number(saved.width)||370))),opacity:Math.max(.55,Math.min(1,Number(saved.opacity)||.92))};}catch{}
    service=await start(path.join(__dirname,'index.html'),app.getPath('userData'));
    await autoInstallGsi();
    await openMain();
    globalShortcut.register('Insert',()=>{if(!overlay||overlay.isDestroyed())return;if(overlay.isVisible())overlay.hide();else overlay.showInactive();});
  }).catch(error=>{
    dialog.showErrorBox('Dota Scout','Не удалось запустить приложение.\n'+(error.code==='EADDRINUSE'?'Локальный порт 32123 занят. Закрой другой экземпляр Dota Scout.':error.message));
    app.quit();
  });
  app.on('window-all-closed',()=>app.quit());
  app.on('will-quit',()=>{globalShortcut.unregisterAll();if(service)service.close();});
}
