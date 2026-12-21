// DSH normally remembers every session selection as the next default, using
// its YAML editor. AG's explicit account default lives in encrypted storage.
// Preserve the native selection interface, decouple the automatic writeback.
import { provideSystemSpeech } from './speech.mjs'
import * as linkedWebSearch from './web-search.mjs'
import { instructionBarrier } from './instructions.mjs'
export const name = 'ag-ui'
export function apply(ctx, { provider, model, paused }) {
  provideSystemSpeech(ctx)
  // web_search through a linked MCP search connector, only once selected. Not
  // in a launch with plugins paused, which pauses linked tools too.
  if (!paused) ctx.plugin(linkedWebSearch)
  let current = { provider, model }
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ ...current }),
    async saveSelection() {
      /* Current session only, saved by agent.model.select. */
    },
    selectAccountDefault(selection) {
      current = { ...selection }
    }
  })
  // Mounted with DSH, before AG's tool manager: a turn DSH starts by itself
  // (a missed scheduled task, for example) waits for AG's AGENTS.md check.
  ctx.plugin(instructionBarrier)
}
