import { modelFavourite, vendorSections } from '../model-policy.ts'
import { tr, language } from '../i18n.ts'
import { tokenNumber } from '../capabilities.ts'
import { effortName } from '../thinking.ts'
import { groupModels, unloadedProviders } from './model-summary.mjs'

export function Favourite({ React, api, profile, group, model }) {
  const { createElement: h } = React
  const [failed, setFailed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const pending = React.useRef(false)
  const item = modelFavourite(api, profile, group, model)
  if (!item) return null
  const zh = language() === 'zh'
  const label = item.starred ? (zh ? '取消收藏' : 'Remove favourite') : zh ? '收藏模型' : 'Add favourite'
  const toggle = async () => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailed(false)
    try {
      setFailed(!await item.toggle())
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <span className="ag-model-favourite">
      <button type="button" title={label} aria-label={label + ' · ' + model} aria-pressed={item.starred}
        aria-disabled={busy} onClick={toggle}>
        <span aria-hidden="true">{item.starred ? '★' : '☆'}</span>
      </button>
      {failed && <small role="status">{zh ? '未保存，请重试' : 'Not saved. Try again.'}</small>}
    </span>
  )
}

// Settings → Models of a managed installation. The stock page could only add
// personal or custom routes, which AG does not load (runtime/ag-ui/managed.mjs).
// This one occupies the same `models` section and reads the account profile
// that already drives the composer, so each figure matches the route the Host
// registers. Choices stay where they take effect: account defaults in AG_>
// Account, the session's model and effort in the composer, the context limit
// in the context card. Only the independent favourite flag is editable here.
export function modelsSection(React, parts, forms) {
  const { createElement: h, useMemo, useSyncExternalStore } = React
  const idle = () => () => {}
  const empty = () => undefined
  function useUnloaded(employee) {
    let form
    try {
      if (!employee) form = forms()?.get('llm-pi-ai')
    } catch {}
    const [subscribe, snapshot] = useMemo(
      () => (form ? [fn => form.subscribe(fn), () => form.getSnapshot()] : [idle, empty]),
      [form]
    )
    return unloadedProviders(useSyncExternalStore(subscribe, snapshot))
  }
  function Levels({ model }) {
    const levels = model.efforts.filter(e => e !== 'off')
    if (!levels.length) return <span title={tr('当前模型未提供可选推理档位。')}>—</span>
    const fallback =
      model.defaultEffort === 'off'
        ? tr('默认关闭')
        : model.defaultEffort
          ? tr('默认') + ' ' + effortName(model.defaultEffort)
          : ''
    return (
      <span title={model.effortReference ? tr('可选档来自内置模型资料。') : tr('可选档来自分组的模型目录。')}>
        {levels.map(effortName).join(' · ')}
        {fallback && <small>{fallback}</small>}
      </span>
    )
  }
  function Window({ model }) {
    const note =
      model.capacity === undefined
        ? [tr('未报告容量'), tr('未报告容量，采用保守上限。')]
        : model.capped
          ? [tr('容量') + ' ' + tokenNumber(model.capacity), undefined]
          : model.capacityReference
            ? [tr('参考内置资料'), tr('容量参考内置模型资料。')]
            : undefined
    return (
      <span>
        {tokenNumber(model.window)}
        {note && <small title={note[1]}>{note[0]}</small>}
        {model.inputLimit !== undefined && <small>
          {language() === 'en' ? 'Input limit ' : '输入上限 '}{tokenNumber(model.inputLimit)}
          {' · '}{model.sharedWindow
            ? (language() === 'en' ? 'Shared window' : '共用窗口')
            : (language() === 'en' ? 'Separate input/output' : '输入与输出独立')}
        </small>}
      </span>
    )
  }
  function Group({ group, profile }) {
    const heading = 'ag-models-' + group.id
    const headers = [tr('模型'), tr('上下文'), tr('输出上限'), tr('推理强度')]
    return (
      <section className="ag-model-group" aria-labelledby={heading}>
        <div className="ag-model-head">
          <h3 id={heading} dir="auto">
            {group.name}
          </h3>
          {group.paused && <span className="ag-model-tag ag-model-paused">{tr('已暂停')}</span>}
          {!group.loaded && <span className="ag-model-tag">{tr('未载入')}</span>}
        </div>
        {group.stale && <p role="status">{tr('分组授权已变化，请核对分组和模型。')}</p>}
        {group.paused && (
          <p>{tr('本机已暂停这个分组的新模型请求。可在「AG_> 账户」的「设备与密钥」中恢复。')}</p>
        )}
        {group.remembered.length ? (
          <ul aria-disabled="true">
            {group.remembered.map(m => (
              <li key={m.id}>
                <bdi title={m.id}>{[m.brandName, m.name, m.detail, m.chatOnly && tr('仅对话')].filter(Boolean).join(' · ')}</bdi>
              </li>
            ))}
          </ul>
        ) : !group.loaded ? (
          <p>
            {group.linked ? '' : tr('已获授权。首次载入这个分组将为本设备开通访问。') + ' '}
            {tr('载入后可在原生模型菜单和指挥画布中使用此分组。')} {tr('可在「AG_> 账户」中载入。')}
          </p>
        ) : !group.models.length ? (
          <p>{tr('这个分组当前没有可选的对话模型。请同步或选择其他分组。')}</p>
        ) : (
          <div role="table" className="ag-model-table" aria-labelledby={heading}>
            <div role="rowgroup" className="ag-model-columns">
              <div role="row">
                {headers.map((label, i) => (
                  <span role="columnheader" key={i}>
                    {label}
                  </span>
                ))}
              </div>
            </div>
            {vendorSections(group.models).map(section => (
            <div role="rowgroup" key={section.key} aria-label={section.name || tr('其他模型')}>
              <div role="row" className="ag-model-brand">
                <span role="rowheader" aria-colspan="4">{section.name || tr('其他模型')}</span>
              </div>
              {section.models.map(model => (
                <div role="row" key={model.id}>
                  <span role="rowheader">
                    <Favourite React={React} api={globalThis.__AG_PRODUCT__} profile={profile} group={group.id} model={model.id} />
                    <bdi title={model.id}>{model.label}</bdi>
                    {model.priceText && <small className="ag-model-price">{model.priceText}</small>}
                    {(model.isDefault || model.images || model.chatOnly) && (
                      <small>
                        {[model.isDefault && tr('新会话默认'), model.chatOnly && tr('仅对话'), model.images && tr('图片输入')]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    )}
                  </span>
                  <span role="cell" data-label={headers[1]} className="ag-model-number">
                    <Window model={model} />
                  </span>
                  <span role="cell" data-label={headers[2]} className="ag-model-number">
                    {tokenNumber(model.output)}
                    {model.outputLimit !== undefined && <small>
                      {language() === 'en' ? 'Route limit ' : '路线上限 '}{tokenNumber(model.outputLimit)}
                    </small>}
                  </span>
                  <span role="cell" data-label={headers[3]}>
                    <Levels model={model} />
                  </span>
                </div>
              ))}
            </div>
            ))}
          </div>
        )}
      </section>
    )
  }
  function ModelsSettings() {
    const profile = parts.useProfile()
    const employee = globalThis.__AG_PRODUCT__?.employee === true || profile?.employee === true
    const unloaded = useUnloaded(employee)
    if (!profile) return <div className="ag-settings">{tr('正在读取 AG 账户…')}</div>
    const groups = groupModels(profile, employee, language())
    return (
      <div className="ag-settings ag-models">
        <h2>{tr('分组模型')}</h2>
        <p>{tr('模型来自已连接的 AG_> 分组，请求计入 AG 账户。容量与推理档位以分组目录为准。')}</p>
        {groups.length ? (
          groups.map(group => <Group group={group} profile={profile} key={group.id} />)
        ) : (
          <p>{tr('没有已授权的分组。')}</p>
        )}
        <div className="ag-model-notes">
          <p>
            {tr(
              '新会话的默认分组和模型在「AG_> 账户」中设置。当前会话的模型和推理强度在输入框的模型菜单中切换，上下文上限在上下文卡片中调整。'
            )}
          </p>
          <p>
            {tr(
              'AG_> 只经已授权的分组发送模型请求。此处不提供自定义或第三方模型提供方，也不使用个人 DeepSeek 密钥。'
            )}
          </p>
          {unloaded.length > 0 && (
            <p className="ag-model-unloaded" role="note">
              {tr('配置文件中的以下提供方不会载入：')}
              {unloaded.map((id, i) => (
                <span key={id}>
                  {i ? ', ' : ''}
                  <code>{id}</code>
                </span>
              ))}
            </p>
          )}
        </div>
      </div>
    )
  }
  return { ModelsSettings }
}
