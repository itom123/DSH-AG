import {
  Problem,
  type Action,
  type Approval,
  type Answers,
  type Questions,
  type Snapshot,
  type Turn,
  type Operation
} from '../shared.ts'
import { validateAnswers, type ToolSet } from './workspace.ts'

type Reply = Extract<Action, { type: 'approve' | 'answer' }>
type Prompt = { approval: Approval; question?: never } | { approval?: never; question: Questions }
type Entry = Prompt & { finish: (choice: boolean | Answers | undefined) => void }

// Two groups can reach the native SDK's questions at the same time. Present
// one at a time and bind replies to a single request, even after cancellation.
export class Decisions {
  #queue: Entry[] = []
  #show: (prompt: Pick<Snapshot, 'approval' | 'question'>) => void
  constructor(show: (prompt: Pick<Snapshot, 'approval' | 'question'>) => void) {
    this.#show = show
  }
  #present() {
    const current = this.#queue[0]
    this.#show({ approval: current?.approval, question: current?.question })
  }
  reply(action: Reply) {
    const entry = this.#queue[0]
    if (action.type === 'approve' && entry?.approval?.id === action.id && typeof action.allow === 'boolean') {
      entry.finish(action.allow)
    } else if (action.type === 'answer' && entry?.question && entry.question.id === action.id) {
      entry.finish(validateAnswers(entry.question, action.answers))
    } else throw new Problem('invalid')
  }
  #request(prompt: Prompt, signal: AbortSignal) {
    return new Promise<boolean | Answers | undefined>(resolve => {
      if (signal.aborted) return resolve(undefined)
      const cancel = () => finish(undefined)
      const finish: Entry['finish'] = value => {
        const index = this.#queue.indexOf(entry)
        if (index < 0) return
        signal.removeEventListener('abort', cancel)
        this.#queue.splice(index, 1)
        if (index === 0) this.#present()
        resolve(value)
      }
      const entry = { ...prompt, finish }
      this.#queue.push(entry)
      signal.addEventListener('abort', cancel, { once: true })
      if (this.#queue.length === 1) this.#present()
    })
  }
  bind(turn: Turn, folder: string, stamp: string, mode: ToolSet['mode'], notify: () => void): ToolSet {
    const records = (turn.operations ??= [])
    const record = (info: Approval) => {
      const old = records.find(item => item.id === info.id)
      if (old) return old
      const { id, tool, model, stage } = info
      // Arguments, command lines and file contents exist only for the prompt.
      const entry: Operation = { id, tool, model, stage, status: 'automatic' }
      records.push(entry)
      return entry
    }
    return {
      folder,
      mode,
      stamp,
      observe: info => {
        record(info)
        notify()
      },
      decide: async (info, signal) => {
        const row = record(info)
        row.status = 'pending'
        const choice = await this.#request({ approval: info }, signal)
        row.status = signal.aborted ? 'stopped' : choice === true ? 'allowed' : 'denied'
        notify()
        return choice === true
      },
      question: async (form, signal) => {
        const result = await this.#request({ question: form }, signal)
        return Array.isArray(result) ? result : undefined
      },
      result: (id, success) => {
        const entry = records.find(op => op.id === id)
        if (!entry || entry.status === 'denied' || entry.status === 'stopped') return
        entry.automatic = entry.status === 'automatic'
        entry.status = success ? 'done' : 'failed'
        notify()
      }
    }
  }
}

export function finishOperations(turn: Turn) {
  for (const row of turn.operations ?? []) {
    if (['automatic', 'allowed', 'pending'].includes(row.status)) row.status = 'stopped'
  }
}
