import type { App } from 'electron'
export type ExitIntent = { orderly: boolean; sessionEnding: boolean; shutdownFailed: boolean }
export function configureUpdates(options: {
  app: App
  base: string
  edition: 'personal' | 'managed'
  review?: boolean
}): void
export function updateExitIntent(intent: ExitIntent): void
export const applicationUpdates: {
  read(): Record<string, unknown>
  watch(fn: (view: Record<string, unknown>) => void): () => void
  request(op: string, token?: string): Promise<Record<string, unknown>>
}
