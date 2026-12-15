'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('equipes', { appelEntrant: () => ipcRenderer.send('appel-entrant') });
