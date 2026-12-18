import { contextBridge, ipcRenderer } from 'electron'
import { acceptsAction, acceptsInput, type EmployeeView, type ManagedBridge } from '../../managed-desktop.ts'

if (process.isMainFrame && location.protocol === 'file:') {
  const api: ManagedBridge = {
    read: () => ipcRenderer.invoke('employee:read'),
    watch: fn => {
      const receive = (_e: Electron.IpcRendererEvent, view: EmployeeView) => fn(view)
      ipcRenderer.on('employee:update', receive)
      return () => {
        ipcRenderer.off('employee:update', receive)
      }
    },
    action: (generation, op, model) =>
      acceptsAction(generation, op, model)
        ? ipcRenderer.invoke('employee:action', generation, op, model)
        : Promise.reject(Error('Denied')),
    secret: (generation, op, value) =>
      acceptsInput(generation, op, value)
        ? ipcRenderer.invoke('employee:input', generation, op, value)
        : Promise.reject(Error('Denied'))
  }
  contextBridge.exposeInMainWorld('employee', api)
  contextBridge.exposeInMainWorld('employeeLanguage', {
    mac: process.platform === 'darwin',
    closePreference: (value?: unknown) =>
      value === undefined || value === 'ask' || value === 'background' || value === 'quit'
        ? ipcRenderer.invoke('employee:close-preference', value)
        : Promise.reject(Error('Denied')),
    choose: (value?: unknown) =>
      value === undefined || value === 'en' || value === 'zh'
        ? ipcRenderer.invoke('employee:language', value)
        : Promise.reject(Error('Denied')),
    watch: (fn: (code: string) => void) => {
      ipcRenderer.on('ag:language', (_event, code) => {
        fn(code)
      })
    }
  })
  ipcRenderer.on('ag:appearance', (_event, dark: unknown) => {
    if (typeof dark === 'boolean') document.documentElement?.classList.toggle('dark', dark)
  })
}
