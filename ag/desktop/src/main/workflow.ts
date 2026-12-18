import { requestLimit } from '../workspace.ts'
import { Problem, type Model, type WorkflowTrace } from '../shared.ts'
import { stageInput, workflowLimit } from '../workflow.ts'
import { execute, type Options } from './engine.ts'
import type { Block } from './files.ts'

export function validateModels(flow: WorkflowTrace, models: Model[], blocks: Block[], start = 0) {
  for (const row of flow.stages.slice(start)) {
    const m = models.find(candidate => candidate.id === row.model)
    if (!m) throw new Problem('model')
    if (!m.images && blocks.some(b => b.type === 'image')) throw new Problem('image')
  }
}

// The main process owns the route for the whole turn. Providers can return text
// for the next stage, never credentials, approval, run limits or routing commands.
export async function runWorkflow(
  o: Options,
  flow: WorkflowTrace,
  current: Block[],
  checkpoint: () => Promise<void>
) {
  if (flow.profile === 'graph') throw new Problem('invalid')
  const timeout = AbortSignal.timeout((o.tools ? 30 : 5) * 60 * 1000)
  const signal = AbortSignal.any([o.signal, timeout])
  let spent = 0
  try {
    for (const [index, row] of flow.stages.entries()) {
      if (signal.aborted) throw new Problem('cancelled')
      row.state = 'active'
      o.phase('starting', spent)
      const catalog = await o.connection.models(signal, o.wallet)
      if (signal.aborted) throw new Problem('cancelled')
      // Catch a removed model before any spend and again between stages.
      validateModels(flow, catalog, current, index)
      const model = catalog.find(candidate => candidate.id === row.model)!
      const final = index === flow.stages.length - 1
      const { brief, reference } = stageInput(flow, index)
      const blocks = final ? o.blocks.slice() : current.slice()
      if (reference) blocks.push({ type: 'text', text: reference })
      const result = await execute({
        ...o,
        signal,
        model,
        blocks,
        stageLabel: row.label,
        stage: {
          brief,
          final,
          limit: o.tools
            ? requestLimit(flow.profile, true, final, !!o.document)
            : final
              ? workflowLimit - spent
              : 1
        },
        delta: final ? o.delta : () => {},
        phase(phase, steps) {
          row.steps = steps
          o.phase(phase, spent + steps)
        }
      })
      if (signal.aborted) throw new Problem('cancelled')
      spent += row.steps
      if (!final) {
        // Keep the entire provisional answer or stop. Silent truncation can
        // change the meaning of a claim in the next step.
        const text = result.answer.trim()
        if (!text || result.drafts.length) throw new Problem('partial')
        if (text.length > 12000) throw new Problem('limit')
        row.result = text
      }
      row.state = 'done'
      if (final) return result
      await checkpoint()
    }
    throw new Problem('workflow')
  } catch (e) {
    if (timeout.aborted && !o.signal.aborted) throw new Problem('timeout')
    throw e
  }
}
