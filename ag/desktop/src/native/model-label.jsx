import { modelFavourite } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { language, tr } from '../i18n.ts'
import { iconFor } from './icon.jsx'

/** What AG adds to one row of DSH's model menu. DSH keeps the menu and the choice. */
export function modelCaption(profile, api, provider, model, locale) {
  const group = Number(/^ag-([1-9]\d*)$/.exec(provider)?.[1])
  const grant = profile?.groups?.find(g => g.groupId === group)
  if (!grant) return undefined
  const rows = profile.catalogs?.[group]
  const { options, retained } = modelOptions(rows, 'chat', model, locale)
  const row = options.find(item => item.id === model)
  // A price counts only while the group's quote does.
  const quoted =
    grant.linked === true &&
    !grant.paused &&
    !grant.stale &&
    !grant.needsVerification &&
    (grant.validUntil == null || grant.validUntil > Date.now())
  return {
    name: row ? [row.name, row.detail].filter(Boolean).join(' · ') : (retained?.name ?? model),
    price: quoted ? row?.priceText : undefined,
    unlisted: !row,
    starred: modelFavourite(api, profile, group, model)?.starred === true
  }
}

export function modelLabel(React, parts) {
  const { createElement: h, Fragment } = React
  const Icon = iconFor(React)
  return function ModelLabel({ provider, model, placement }) {
    const profile = parts.useProfile()
    const caption = modelCaption(profile, globalThis.__AG_PRODUCT__, provider.id, model.id, language())
    if (!caption) return <bdi>{model.name}</bdi>
    if (placement !== 'option')
      return (
        <bdi className="ag-model-current" title={model.id}>
          {caption.name}
        </bdi>
      )
    const note = caption.unlisted ? tr('未列入桌面端兼容清单') : caption.price
    return (
      <span className="ag-model-option" title={model.id}>
        <span>
          {caption.starred && (
            <>
              <span role="img" aria-label={tr('已收藏')}>
                <Icon name="star-fill" />
              </span>{' '}
            </>
          )}
          <bdi>{caption.name}</bdi>
        </span>
        {note && <small>{note}</small>}
      </span>
    )
  }
}
