export function mcpChannel(role: 'main' | 'host'): {
  readonly hello: string
  start(peer: unknown): void
  seal(value: unknown): string
  open(frame: unknown): unknown
  close(): void
}
