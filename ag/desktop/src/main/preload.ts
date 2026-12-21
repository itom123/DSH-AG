import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop, Snapshot } from '../shared.ts'

// Restore the correct paper and mark while local account recovery is
// still in progress. This boolean never exposes IPC to page scripts.
ipcRenderer.on('ag:appearance', (_event, dark: unknown) => {
  if (typeof dark === 'boolean') document.documentElement?.classList.toggle('dark', dark)
})
const ag: Desktop = {
  platform: process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux',
  closePreference: value => ipcRenderer.invoke('ag:close-preference', value),
  language: value => ipcRenderer.invoke('ag:language', value),
  onLanguage: listener => {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value)
    ipcRenderer.on('ag:language', receive)
    return () => ipcRenderer.off('ag:language', receive)
  },
  harness: (visible, refresh, recovery) => ipcRenderer.invoke('ag:harness', visible, refresh, recovery),
  onArchive: listener => {
    ipcRenderer.on('ag:archive', listener)
    return () => ipcRenderer.off('ag:archive', listener)
  },
  onExit: listener => {
    ipcRenderer.on('ag:host-exit', listener)
    return () => ipcRenderer.off('ag:host-exit', listener)
  },
  send: action => ipcRenderer.invoke('ag:action', action),
  listen: listener => {
    const receive = (_: Electron.IpcRendererEvent, state: Snapshot) => listener(state)
    ipcRenderer.on('ag:update', receive)
    return () => ipcRenderer.off('ag:update', receive)
  }
}
contextBridge.exposeInMainWorld('ag', ag)
