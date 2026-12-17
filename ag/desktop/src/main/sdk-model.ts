import { tuneModels, type TuningBook } from '../capabilities.ts'
import { Problem, type Model } from '../shared.ts'
import { tuningBook, type SavedModels } from './model-memory.ts'

// Snapshot only local preferences from the account/key-scoped saved settings.
// Saved display rows, capabilities, routes and prices are never authority.
export function sdkTuning(groups: readonly number[], read: (group: number) => SavedModels | undefined): TuningBook {
  return Object.fromEntries(groups.flatMap(group =>
    Object.entries(tuningBook(group, read(group))).map(([key, { cap, childEffort }]) =>
      [key, { cap, childEffort }] as const)))
}

// Always start with the freshly verified row for this exact group and ID.
// In particular, never merge the original Options.model into a renewed row.
export function sdkModel(rows: Model[], group: number, id: string, tuning?: TuningBook): Model {
  const model = rows.find(row => row.id === id)
  if (!model) throw new Problem('model')
  return tuneModels(group, [model], tuning)[0]
}
