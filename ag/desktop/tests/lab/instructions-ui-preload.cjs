// The product bridge of instructions-ui.mjs: only the tools operation the
// Settings pane uses, answered by the test's Electron main process.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('agProduct', { tools: arg => ipcRenderer.invoke('ag:product', arg) })
