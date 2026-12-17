import { modelOptions } from '../model-options.ts'
import { contextBudget } from '../capabilities.ts'

// Settings → Models in AG_> describes what the Host registers for each of the
// customer's groups: the offered models, the context window and output
// reserve that runtime/presets.mjs `modelLimits` derives from the same tuned
// catalog, and the thinking levels AG's catalog declares. Display only:
// routing, entitlement and billing stay with AG and its loopback forwarder.
export function groupModels(profile, employee, locale = 'en') {
  if (!Array.isArray(profile?.groups)) return []
  if (employee === true || profile.employee === true) {
    const assigned = profile.groups.length === 1 && profile.groups[0]
    if (assigned?.linked !== true || !Number.isSafeInteger(assigned.groupId) || assigned.groupId <= 0)
      return []
  }
  const home = profile.groups.some(g => g.groupId === profile.defaultGroup) ? profile.defaultGroup : undefined
  // The explicit picker may suggest a first row. A default badge is a
  // statement about a saved preference or the actual initial selection.
  const preferred = profile.preferred?.[home] ?? (profile.selected === home ? profile.model : undefined)
  return profile.groups.map(group => {
    const catalog = profile.catalogs?.[group.groupId]
    const stale = group.stale === true
    const available = group.linked === true && !group.paused && !stale
    const remembered = group.needsVerification && !catalog?.length && !stale && group.linked && !group.paused
      ? modelOptions(profile.modelMemory?.[group.groupId]?.models, 'chat', undefined, locale).options : []
    return {
      id: group.groupId,
      name: group.group,
      stale,
      remembered,
      loaded: Array.isArray(catalog),
      linked: group.linked === true,
      paused: group.paused === true,
      isDefault: group.groupId === home,
      models: modelOptions(catalog, 'chat', undefined, locale).options.map(model => {
        const { window, output } = contextBudget(model, catalog)
        return {
          id: model.id,
          ...(model.vendor && { vendor: model.vendor }),
          ...(model.vendorId && { vendorId: model.vendorId }),
          brandName: model.brandName,
          brandKey: model.brandKey,
          chatOnly: model.chatOnly,
          label: model.detail ? model.name + ' · ' + model.detail : model.name,
          priceText: available && !group.needsVerification && (group.validUntil == null || group.validUntil > Date.now()) ? model.priceText : undefined,
          window,
          output,
          inputLimit: model.route?.input,
          outputLimit: model.route ? model.maxOutput : undefined,
          sharedWindow: model.route?.shared,
          capacity: model.context,
          capped: model.context !== undefined && window < model.context,
          capacityReference: model.contextSource === 'reference',
          images: model.images === true,
          efforts: model.efforts ?? [],
          defaultEffort: model.defaultEffort,
          effortReference: model.effortSource === 'reference',
          isDefault: available && group.groupId === home && model.id === preferred
        }
      })
    }
  })
}

// host.mjs restates the `llm-pi-ai` row so that AG's registered groups stay
// the only routes. A provider a person writes into that row of the profile
// patch therefore never loads; the settings form still reports the person's
// own layer, so the Models section names these entries instead of letting
// them disappear silently.
export function unloadedProviders(form) {
  const own = form?.user?.providers
  if (!own || typeof own !== 'object' || Array.isArray(own)) return []
  const live = form?.value?.providers
  const loaded = live && typeof live === 'object' && !Array.isArray(live) ? live : {}
  return Object.keys(own)
    .filter(id => !Object.hasOwn(loaded, id))
    .sort((a, b) => a.localeCompare(b))
}
