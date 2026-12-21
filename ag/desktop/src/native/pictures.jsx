import { tr, language } from '../i18n.ts'
import { modelOptions } from '../model-options.ts'
import { pictureCommand, picturePrefix, pictureSizes } from '../../runtime/ag-ui/picture-intent.mjs'

// Part of the native input dock. Keep ordinary chat uncluttered. The DSH
// editor owns the draft, chips, attachments and undo history throughout.
export function pictureControls(React, parts, scope) {
  const { createElement: h, useSyncExternalStore, useCallback } = React
  const { Icon, useProfile, employee } = parts
  function Options({ id, actx, models, input, state, command }) {
    const profile = useProfile()
    const route = useSyncExternalStore(
      useCallback(cb => models.store.subscribe(cb), [models]),
      () => models.store.getSnapshot()
    )
    const permissions = scope.sessions.binding(id)?.session?.projections.faceOf('permissions')
    const readOnly = useSyncExternalStore(
      useCallback(cb => permissions?.subscribe(cb) ?? (() => {}), [permissions]),
      () => permissions?.getSnapshot()?.currentValue === 'read-only'
    )
    if (!profile || (!employee && !profile.imageShortcut)) return null
    const active = profile.groups.find(g => 'ag-' + g.groupId === route.current?.provider)
    const blocked = employee?.notice(profile, route)
    const expired = active?.stale
    const choices = modelOptions(active?.generation, 'generation', command.model, language())
    const available =
      !readOnly &&
      !blocked &&
      profile.imageShortcut &&
      !expired &&
      active?.linked &&
      !active.paused &&
      route.routable !== false &&
      Array.isArray(active.generation) &&
      choices.options.length > 0
    const list = available ? choices.options.map(m => m.id) : []
    const missing = readOnly
      ? tr('只读会话无法保存图片')
      : active?.paused
        ? tr('分组已暂停')
        : expired
          ? tr('分组授权已变化，请核对分组和模型。')
          : !active?.linked || route.routable === false
            ? tr('请先连接当前分组')
            : !profile.imageShortcut || !active.generation
              ? tr('此分组还未授权 AG 生图')
              : tr('当前分组没有可用的生图模型')
    const unmatched = !!command.model && !list.includes(command.model)
    const change = (key, value) => {
      // Use the trigger service's compare-and-swap edit, never setDraft.
      // An intervening keystroke or session change must preserve the draft.
      if (
        (key === 'model' && value && !list.includes(value)) ||
        (employee && (employee.current() !== profile || employee.notice(profile, route))) ||
        actx !== scope.sessions.scope(id) ||
        state !== input.state.getSnapshot() ||
        route !== models.store.getSnapshot() ||
        !actx.bail(actx, 'slash/input-insert-text', {
          text: picturePrefix({ ...command, [key]: value }),
          span: { start: 0, end: command.end, draftRev: state.draftRev }
        })
      ) {
        input.notify('error', tr('草稿或分组已变化，请重新选择图片参数。'))
      }
      input.focus()
    }
    const status = !available
      ? blocked || missing
      : command.invalid
        ? tr('请检查图片参数')
        : unmatched
          ? choices.retained?.reason || tr('请重选生图模型')
          : tr('生成前确认费用')
    const settings = () => window.dispatchEvent(new Event('ag-show-visuals'))
    const group = active?.group ?? tr('分组')
    return (
      <div className="ag-picture-dock">
        <div className="ag-picture-bar" role="group" aria-label={tr('AG 生图')} data-ready={available}>
          {employee ? (
            active && (
              <span title={group} dir="auto">
                {group}
              </span>
            )
          ) : (
            <button
              type="button"
              title={tr('查看分组与图片模型') + ' · ' + group}
              aria-label={tr('查看分组与图片模型')}
              aria-description={group}
              onClick={settings}
            >
              <Icon name="art" />
              <span title={group}>{group}</span>
            </button>
          )}
          {available && !command.invalid && (
            <>
              <select
                aria-label={tr('生图模型')}
                title={command.model || tr('自动选择生图模型')}
                value={command.model ?? ''}
                onChange={e => change('model', e.currentTarget.value)}
              >
                <option value="">{tr('自动选择生图模型')}</option>
                {unmatched && (
                  <option value={command.model} disabled>
                    {choices.retained?.name ?? command.model}
                  </option>
                )}
                {choices.options.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <select
                aria-label={tr('图片尺寸')}
                title={command.size || tr('自动选择尺寸')}
                value={command.size ?? ''}
                onChange={e => change('size', e.currentTarget.value)}
              >
                <option value="">{tr('自动选择尺寸')}</option>
                {pictureSizes.map(s => (
                  <option key={s} value={s}>
                    {s.replace('x', ' × ')}
                  </option>
                ))}
              </select>
            </>
          )}
          <span role="status" title={status} data-warning={!available || command.invalid || unmatched}>
            {status}
          </span>
          {!employee && !available && (
            <button type="button" onClick={settings}>
              {tr('查看权限')}
            </button>
          )}
        </div>
      </div>
    )
  }
  return function PictureOptions({ agSession: id, models }) {
    const actx = scope.sessions.scope(id)
    const input = actx && scope.conversation.input.for(actx)
    const state = useSyncExternalStore(
      useCallback(cb => input?.state.subscribe(cb) ?? (() => {}), [input]),
      () => {
        const s = input?.state.getSnapshot()
        return s?.phase === 'plain' && /^\/image(?:\s|$)/.test(s.draft) ? s : undefined
      }
    )
    const command = state && pictureCommand(state.draft)
    if (!command) return null
    return <Options id={id} actx={actx} models={models} input={input} command={command} state={state} />
  }
}
