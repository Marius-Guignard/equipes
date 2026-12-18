'use strict';
const { app, BrowserWindow, Menu, session, dialog, Tray, nativeImage, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null, tray = null, quitting = false;
const cache = process.argv.includes('--hidden');

// une seule appli à la fois : un 2e lancement rouvre la fenêtre
if (!process.env.EQUIPES_MULTI && !app.requestSingleInstanceLock()) { app.quit(); }
else app.on('second-instance', () => montrer());

function montrer() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.setAlwaysOnTop(true); win.focus(); win.setAlwaysOnTop(false);
}

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 720, minWidth: 800, minHeight: 450,
    title: 'Équipes', icon: path.join(__dirname, 'renderer', 'app-icon.png'), backgroundColor: '#2a0845', autoHideMenuBar: true,
    show: !cache,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false }
  });
  win.setAspectRatio(16 / 9);
  // caméra et micro autorisés pour les appels
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'fullscreen'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ['media', 'fullscreen'].includes(perm));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });   // fermer = rester en veille pour recevoir les appels
  win.on('closed', () => { win = null; });
}

// Mise à jour automatique : l'appli regarde sur GitHub s'il y a une nouvelle version
function miseAJourAuto() {
  if (!app.isPackaged) return;            // pas quand on lance depuis les sources
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch (e) { return; }
  // Installée avec le paquet .deb : l'installation demande le mot de passe de l'ordinateur (Linux l'impose)
  let deb = false;
  try { deb = process.platform === 'linux' && fs.readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8').trim() === 'deb'; } catch (e) { }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = !deb;   // avec le .deb, on ne demande le mot de passe qu'à la demande de la personne
  autoUpdater.on('error', () => { });
  autoUpdater.on('update-downloaded', info => {
    dialog.showMessageBox(win || undefined, {
      type: 'info', buttons: [deb ? 'Installer maintenant' : 'Redémarrer maintenant', 'Plus tard'], defaultId: 0, cancelId: 1,
      title: 'Mise à jour d’Équipes', message: 'La version ' + info.version + ' est prête.',
      detail: deb ? 'Le mot de passe de l’ordinateur te sera demandé pour l’installer. L’appli redémarrera ensuite.'
        : 'Redémarre l’appli pour l’installer. Sinon, elle s’installera à la prochaine fermeture.'
    }).then(r => { if (r.response === 0) { quitting = true; autoUpdater.quitAndInstall(); } }).catch(() => { });
  });
  const verifier = () => autoUpdater.checkForUpdates().catch(() => { });
  verifier();
  setInterval(verifier, 4 * 3600 * 1000);
}

function creerIcone() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'renderer', 'app-icon.png')).resize({ width: 20, height: 20 });
    tray = new Tray(img);
    tray.setToolTip('Équipes — en attente d’appels');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Ouvrir Équipes', click: montrer },
      { label: 'Quitter', click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on('click', montrer);
  } catch (e) { }
}

app.on('before-quit', () => { quitting = true; });
ipcMain.on('appel-entrant', () => montrer());

app.whenReady().then(() => {
  createWindow(); creerIcone(); miseAJourAuto();
  // démarre avec l'ordinateur, en silence, pour être joignable même « fermée »
  if (app.isPackaged && process.platform === 'win32') {
    try { app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] }); } catch (e) { }
  }
});
app.on('window-all-closed', () => { });
