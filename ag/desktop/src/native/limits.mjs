import { modelAdapter } from '../graph-models.ts'

// Use the very same namespace, number parser, optimistic revision and mutation
// service as the DSH Subagent plugin. Hosts lacking model selection still
// expose the two numeric fields.
// Never write these account-wide settings on opening, importing or running a map.
export function limitsAdapter(forms, { SettingsFormModel, settingsNumberField }) {
  const field = (name, min) => {
    const spec = settingsNumberField(name)
    return {
      ...spec,
      parse(text) {
        const op = spec.parse(text)
        return op?.kind === 'set' &&
          Number.isSafeInteger(op.value) &&
          op.value >= min &&
          !Object.is(op.value, -0)
          ? op
          : undefined
      }
    }
  }
  const form = new SettingsFormModel(forms.get('subagent'), [
    field('maxDepth', 0),
    field('maxActiveSubagents', 1)
  ])
  const store = form.bind(() => ({
    ...form.shell(),
    depth: form.field('maxDepth').text,
    capacity: form.field('maxActiveSubagents').text
  }))
  const actions = form.actions()
  let models
  try {
    models = modelAdapter(forms.get('subagent-model-selection-settings'))
  } catch {}
  return {
    models,
    status: () => store.getSnapshot(),
    watch: cb => store.subscribe(cb),
    edit: (key, text) => {
      if (key !== 'depth' && key !== 'capacity') throw Error('Unknown subagent limit')
      if (typeof text !== 'string' || text.length > 18) return
      actions.edit(key === 'depth' ? 'maxDepth' : 'maxActiveSubagents', text)
    },
    discard: () => actions.discard(),
    async save() {
      const state = store.getSnapshot()
      if (!state.available || !state.writable || state.invalid || state.saving || !state.dirty) return false
      await form.save()
      const current = store.getSnapshot()
      return !current.dirty && !current.failed
    },
    dispose: () => {
      models?.dispose()
      form.dispose()
    }
  }
}
