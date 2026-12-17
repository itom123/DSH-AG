/** Optional AG palette via public ThemeRuntime registration; no preference write. */
export const name = 'ag-entry-theme'
/** Wait for the public theme service. */
export const inject = ['theme']
/**
 * Add selectable AG palettes and release each through the owning plugin scope.
 * @param {object} ctx Client plugin context with theme and effect services.
 * @returns {void} Registration only; never selects a theme or changes an account.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.theme.register({
    id: 'ag-entry-paper', colorScheme: 'light', tokens: { '--dsw-alias-bg-base': '#ffffff' }
  }), 'AG entry: paper palette')
  ctx.effect(() => ctx.theme.register({
    id: 'ag-entry-ink', colorScheme: 'dark', tokens: { '--dsw-alias-bg-base': '#000000' }
  }), 'AG entry: ink palette')
}
