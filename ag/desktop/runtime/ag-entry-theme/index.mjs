/** Theme-only host entry for the documented dynamic client plugin loader. */
import z from '@deepseek-ai/schemastery'
/** Plugin identity distinct from the historical AG UI plugin. */
export const name = 'ag-entry-theme'
/** This host entry accesses no host service. */
export const inject = []
/** Empty configuration; this plugin grants no capabilities. */
export const Config = z.object({})
/**
 * Declare the host half; client theme registration owns all effects.
 * @param {import('@deepseek-ai/cordis').Context} _ctx Owning plugin context.
 * @returns {void} No host service, file, session or transport is started.
 */
export function apply(_ctx) {}
