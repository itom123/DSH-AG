// Build-time imports from the hash-checked upstream Electron shell.
declare module '@dsh-shell/preload-app.ts' {
  export function createProductApi(): object
}
declare module '@dsh-shell/ipc.ts' {
  export const DESKTOP_IPC: { readonly directoryPick: string }
}
