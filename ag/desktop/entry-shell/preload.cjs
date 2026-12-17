'use strict'
const { contextBridge, ipcRenderer } = require('electron')
// A single read-only operation. No channel, path, URL, command or account parameters.
contextBridge.exposeInMainWorld('agEntry', Object.freeze({
  readiness: () => ipcRenderer.invoke('ag-entry:readiness')
}))
