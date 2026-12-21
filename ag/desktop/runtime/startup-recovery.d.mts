/** The shared ownership primitive used by the main bundle and the standalone Host. */
export function lockProfileFile(file: string, expected?: string): { id: string; release(): void }
