import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const script = '../scripts/workbench-ui.mjs'
const { supportEntries } = await import(script)

export type Draft = { text: string; references: unknown[]; command?: { token: string } }
export type Writer = (draft: Draft) => void
type Phase = 'plain' | 'claimed' | 'adjudicating' | 'submitting' | 'sending'

export const stock = await readFile(
  new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url),
  'utf8'
)
export const entry = supportEntries((text: string, match: string, updated: string, count = 1) => {
  assert.equal(text.split(match).length - 1, count, match)
  return text.split(match).join(updated)
}).find(([name]: [string]) => name === 'dsh-client-ui-conversation')
export const staged: string = entry[2](stock)
export const tick = () => new Promise(resolve => setTimeout(resolve, 0))

// One method of the conversation client, as text, from its name to the brace
// that closes it.
function method(source: string, head: string) {
  const start = source.indexOf(head)
  assert.ok(start >= 0, head)
  assert.equal(source.indexOf(head, start + 1), -1, 'one ' + head)
  let depth = 0
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1)
  }
  throw Error('unclosed ' + head)
}
const methods = (...texts: string[]) => new Function('return {' + texts.join(',') + '}')()

// A Session input reduced to what bindDraftPersistence touches. publish(),
// persistCurrentDraft() and bindDraftPersistence() are the staged client's.
const dsh = methods(
  method(staged, 'bindDraftPersistence(write){'),
  method(staged, 'publish(){const next=this.compose();'),
  method(staged, 'persistCurrentDraft(){')
)
export function session() {
  const listeners = new Set<() => void>()
  let current = { phase: 'plain' as Phase, draft: '', draftRev: 0 }
  const shell = {
    ...dsh,
    persistDraft: undefined as Writer | undefined,
    lastPublishedDraft: undefined as Draft | undefined,
    draftSnapshot: { text: '', references: [] } as Draft,
    disposed: false,
    // DSH's createSnapshotStore with its default synchronous notification.
    state: {
      getSnapshot: () => current,
      set(next: typeof current) {
        current = next
        for (const listener of [...listeners]) listener()
      },
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => void listeners.delete(listener)
      }
    },
    phase: 'plain' as Phase,
    rev: 0,
    compose() {
      return { phase: shell.phase, draft: shell.draftSnapshot.text, draftRev: shell.rev }
    },
    listeners,
    // An editor commit: a new semantic snapshot, then DSH's onEditorUpdate publish.
    edit(text: string, command?: string) {
      shell.draftSnapshot = { text, references: [], ...(command ? { command: { token: command } } : {}) }
      shell.rev++
      shell.publish()
    },
    // The machine's transitions as SessionInputShell.run() publishes them.
    enter(phase: Phase = 'sending') {
      shell.phase = phase
      shell.publish()
    },
    // sink-settled or submit-settled ok: commit-draft, then run()'s publish.
    accept(retained = '') {
      shell.phase = 'plain'
      shell.edit(retained)
      shell.publish()
    },
    refuse() {
      shell.phase = 'plain'
      shell.publish()
    },
    dispose() {
      shell.disposed = true
      shell.phase = 'plain'
      shell.publish()
    }
  }
  return shell
}
// The mounted view: DefaultConversationViews binds, flushes, and unbinds on unmount.
export function mount(shell: ReturnType<typeof session>, write: Writer) {
  const unbind = shell.bindDraftPersistence(write)
  shell.persistCurrentDraft()
  return unbind as () => void
}
