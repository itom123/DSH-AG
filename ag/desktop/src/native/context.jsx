import { language, tr } from '../i18n.ts'
import { modelOptions } from '../model-options.ts'
import {
  allowedEffort,
  contextBudget,
  contextPresets,
  tokenNumber,
  pressureValue,
  fallbackWindow
} from '../capabilities.ts'
import { applied, projected, sessionRoute } from './session-route.ts'
import { effortName } from '../thinking.ts'
import { realmAdmissions } from './admission.mjs'

const exact = n => (n === undefined ? '—' : n.toLocaleString('en-US'))
export function contextEstimate(tokens, total, format = tokenNumber) {
  return (tokens == null ? '—' : '~' + format(tokens)) + ' / ' + format(total)
}
const skip = () => {}
export function contextControls(React, api, read, parts, scope, Tooltip, useRun) {
  const { createElement: h, useState, useRef, useEffect, useSyncExternalStore, useCallback } = React
  const { Icon, useProfile, employee } = parts
  function Form({ model, group, models, tokens, pressure, initial, onClose, locked, id, session, profile }) {
    const directory = modelOptions(profile?.catalogs[group], 'tools', model.id, language())
    const label = directory.options.find(m => m.id === model.id) ?? directory.retained
    const saved = !employee && profile?.modelMemory?.[group]?.preferences?.find(row => row.id === model.id)
    const savedCap = saved?.cap ?? model.cap
    const [effort, choose] = useState(initial ?? ''),
      [child, pin] = useState(saved?.childEffort ?? model.childEffort ?? ''),
      [cap, limit] = useState(savedCap && contextPresets(model).includes(savedCap) ? savedCap.toString() : '')
    const [busy, working] = useState(false),
      [error, fail] = useState('')
    const [confirm, ask] = useState(false),
      [compacting, setCompacting] = useState(false)
    // /compact here goes straight to commands.execute. While a prompt of this
    // session may still be admitted (scripts/workbench-ui.mjs admitOnce), also
    // one restored from an earlier page or launch, the confirmation must say so
    // first; confirming then accepts it explicitly.
    const ledger = realmAdmissions()
    const [warned, warn] = useState(false)
    const submitting = useRef(false)
    const dialog = useRef(null)
    useEffect(() => {
      const el = dialog.current
      el.showModal()
      return () => el.close()
    }, [])
    const full = model.context ?? fallbackWindow
    const presets = contextPresets(model)
    const capacity = cap ? Number(cap) : full
    const valid = cap === '' || (Number.isSafeInteger(capacity) && capacity >= 8192 && capacity <= full)
    const peers = profile?.catalogs[group]
    const active = contextBudget(model, peers)
    const lastInput = pressure?.pressureTokens
    const {
      compact,
      output,
      adaptive,
      window: proposed
    } = valid ? contextBudget({ ...model, cap: capacity }, peers) : active
    const percentage = Math.round((compact / proposed) * 100)
    const invalidChild = !!child && !model.efforts?.includes(child)
    const unsupported = (!!effort && !model.efforts?.includes(effort)) || invalidChild
    const changed = () => {
      if (!parts.catalog) return false
      const live = parts.catalog.current()
      const grant = live?.groups.find(g => g.groupId === group)
      const row = live?.catalogs[group]?.find(m => m.id === model.id)
      return (
        !grant?.linked ||
        grant.paused ||
        grant.stale ||
        !row ||
        row.vendorId !== model.vendorId ||
        (!grant.needsVerification && model.priceText !== row.priceText) ||
        model.context !== row.context ||
        (employee && employee.notice(live, models.store.getSnapshot()))
      )
    }
    async function compactNow() {
      if (locked || busy || submitting.current) return
      if (changed()) return fail(tr('分组、模型或费率已更新。请刷新并核对后再试。'))
      if (ledger.unreadable || ledger.pending(id)) return fail(tr('会话未就绪或正在执行。请稍后重试。'))
      // Even a retry under the same request ID can be a new interruption.
      const records = ledger.snapshot(id).records
      const earlier = records.some(record => !record.released) && records
      if (!confirm) {
        ask(true)
        warn(earlier)
        return
      }
      // The warning must have been on screen for this confirmation.
      if (earlier !== warned) {
        warn(earlier)
        return
      }
      const state = session?.getSnapshot()
      const route = models.store.getSnapshot().current
      if (
        !state ||
        state.running ||
        state.removed ||
        scope.sessions.binding(id)?.session !== session ||
        !route ||
        route.provider !== 'ag-' + group ||
        route.model !== model.id ||
        route.reasoningEffort !== initial
      ) {
        fail(tr('会话未就绪或正在执行。请稍后重试。'))
        ask(false)
        return
      }
      submitting.current = true
      working(true)
      setCompacting(true)
      fail('')
      if (earlier) ledger.release(id, false)
      try {
        // DSH owns eligibility, summary generation and the recorded result.
        // "matched" acknowledges dispatch only. Never report it as success.
        const receipt = await session.command('/compact')
        if (!receipt?.ok || !receipt.value?.matched) throw Error()
        onClose()
      } catch {
        fail(tr('无法执行 /compact，请检查当前会话或稍后重试。'))
      } finally {
        submitting.current = false
        ask(false)
        warn(false)
        working(false)
        setCompacting(false)
      }
    }
    async function apply(event) {
      event.preventDefault()
      if (!valid || busy || locked || unsupported || confirm || submitting.current) return
      if (changed()) return fail(tr('分组、模型或费率已更新。请刷新并核对后再试。'))
      const state = models.store.getSnapshot()
      const route = state.current
      if (
        state.pending ||
        state.status !== 'ready' ||
        !route ||
        route.provider !== 'ag-' + group ||
        route.model !== model.id ||
        route.reasoningEffort !== initial
      ) {
        fail(tr('当前模型已更改，请重新打开设置。'))
        return
      }
      submitting.current = true
      working(true)
      fail('')
      try {
        if (
          !employee &&
          ((capacity !== full ? capacity : undefined) !== (saved?.cap ?? model.cap) ||
            (child || undefined) !== (saved?.childEffort ?? model.childEffort))
        ) {
          await read(
            api.tuning(group, model.id, capacity === full ? undefined : capacity, child || undefined)
          )
          await models.load()
        }
        if ((effort || undefined) !== initial) {
          const now = models.store.getSnapshot()
          const current = now.current
          if (
            changed() ||
            now.pending ||
            now.status !== 'ready' ||
            current?.model !== model.id ||
            current.provider !== route.provider ||
            current.reasoningEffort !== initial
          )
            throw Error(tr('当前模型已更改，请重新打开设置。'))
          const target = {
            provider: route.provider,
            model: model.id,
            ...(effort ? { reasoningEffort: effort } : {})
          }
          const selecting = models.select(target)
          const generation = models.generation
          const result = await selecting
          if (!result?.ok) throw Error(tr('未能切换推理强度。请在任务结束后重试。'))
          if (
            !(await projected(models, generation, target)) ||
            changed() ||
            models.generation !== generation ||
            !applied(models.store.getSnapshot(), target)
          )
            throw Error(tr('当前模型已更改，请重新打开设置。'))
          await read(
            api.rememberModel({
              group,
              model: model.id,
              sequence: parts.catalog.current().catalogSequence,
              effort: effort || null
            })
          )
        }
        onClose()
      } catch (e) {
        fail(e.message)
      } finally {
        submitting.current = false
        working(false)
      }
    }
    const options = (model.efforts ?? []).map(e => (
      <option key={e} value={e}>
        {effortName(e)}
      </option>
    ))
    return (
      <dialog
        ref={dialog}
        onCancel={e => (busy ? e.preventDefault() : onClose())}
        className="ag-group-popover ag-tuning"
        aria-label={tr('推理与上下文')}
      >
        <header>
          <h2>{tr('推理与上下文')}</h2>
          <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <form onSubmit={apply} onChange={() => ask(false)} data-confirm={confirm || undefined}>
          <div className="ag-context-model">
            {tr('当前所选模型')} ·{' '}
            <bdi title={model.id}>
              {label?.name ?? model.id}
              {label?.detail ? ' · ' + label.detail : ''}
            </bdi>
            {directory.retained && profile && <p role="status">{directory.retained.reason}</p>}
          </div>
          {employee && (
            <p className="ag-context-model" role="status">
              {profile.changed.has(model.id) && tr('费率已更新，请核对。')} {tr('单价')} ·{' '}
              <bdi>{model.priceText || tr('暂无费率')}</bdi>
            </p>
          )}
          <div className="ag-context-stat">
            <span>{tr('当前占用')}</span>
            <strong>{contextEstimate(tokens, active.window, exact)}</strong>
          </div>
          <div className="ag-range" aria-hidden="true">
            {tokens !== undefined && (
              <i style={{ width: Math.min(100, (100 * tokens) / active.window) + '%' }} />
            )}
            <b style={{ left: (100 * active.compact) / active.window + '%' }} />
          </div>
          <p>
            {tokens === undefined ? tr('等待模型返回用量。') : tr('按最近一次输入和之后的对话变化估算。')}
            {Number.isFinite(lastInput) && lastInput >= 0 && (
              <>
                {' '}
                {tr('上次输入')} {exact(lastInput)} tokens{tr('。')}
              </>
            )}
          </p>
          {!confirm && (
            <>
              <div className="ag-tune-grid">
                <label>
                  {tr('此会话推理强度')}
                  <select
                    aria-label={tr('此会话推理强度')}
                    disabled={locked || busy || (!options.length && !unsupported)}
                    value={effort}
                    onChange={e => choose(e.target.value)}
                  >
                    <option value="">
                      {tr('服务默认')}
                      {model.defaultEffort ? ' · ' + effortName(model.defaultEffort) : ''}
                    </option>
                    {effort && !model.efforts?.includes(effort) && (
                      <option disabled value={effort}>
                        {tr('已不可用')}
                      </option>
                    )}
                    {options}
                  </select>
                </label>
                {!employee && (
                  <label>
                    {tr('子智能体推理强度')}
                    <select
                      aria-label={tr('子智能体推理强度')}
                      disabled={locked || busy || (!options.length && !invalidChild)}
                      value={child}
                      onChange={e => pin(e.target.value)}
                    >
                      <option value="">{tr('由任务决定')}</option>
                      {invalidChild && (
                        <option disabled value={child}>
                          {child} · {tr('已不可用')}
                        </option>
                      )}
                      {options}
                    </select>
                  </label>
                )}
              </div>
              <p>
                {options.length
                  ? model.effortSource
                    ? tr('可选档来自内置模型资料。')
                    : tr('可选档来自分组的模型目录。')
                  : tr('当前模型未提供可选推理档位。')}
                {!employee && options.length > 0 && (
                  <>
                    {' '}
                    {tr('子智能体设置适用于本分组使用此模型的新委派。')}{' '}
                    {child ? tr('将优先使用指定档位。') : tr('由原生任务指定或继承。')}
                  </>
                )}
              </p>
              <div className="ag-tune-grid">
                {!employee && (
                  <label>
                    {tr('上下文上限')}
                    <select
                      aria-label={tr('上下文上限')}
                      disabled={locked || busy || full < 8192}
                      value={cap}
                      onChange={e => limit(e.target.value)}
                    >
                      <option value="">
                        {tr('默认')} · {tokenNumber(full)} tokens
                      </option>
                      {presets.map(value => (
                        <option key={value} value={value}>
                          {tokenNumber(value)} tokens
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {employee && (
                  <label>
                    {tr('上下文上限')}
                    <output>{exact(active.window)} tokens</output>
                  </label>
                )}
                <label>
                  {tr('自动压缩')} {valid && '· ~' + percentage + '%'}
                  <output>{valid ? exact(compact) : '—'} tokens</output>
                </label>
              </div>
              {!employee && (
                <p className="ag-context-impact">
                  {tr('较小上限会更早自动压缩，较大上限可保留更多近期上下文。')}
                </p>
              )}
              <p>
                {!model.context
                  ? tr('未报告容量，采用保守上限。')
                  : model.contextSource
                    ? tr('容量参考内置模型资料。')
                    : tr('容量来自分组的模型目录。')}{' '}
                {tr('上限')} {exact(full)}
                {!employee && <> {tr('选择默认恢复设置。修改影响本分组所有使用此模型的会话。')}</>}
              </p>
              {(!valid || proposed !== active.window) && (
                <p className="ag-route-note">
                  {tr('保存前的阈值')} · {exact(active.compact)} tokens
                </p>
              )}
              <details
                className="ag-compact-guide"
                onToggle={e => {
                  if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' })
                }}
              >
                <summary>{tr('何时自动压缩？会保留什么？')}</summary>
                <p>
                  {tr(
                    '每个模型步骤前检查估算用量。切换模型时，按目标窗口检查。阈值取窗口的 80% 与扣除预留输出后容量的较小值，向下取整。'
                  )}
                </p>
                <p>
                  {tr(adaptive ? '输出随输入调整，最多' : '预留输出最多')} {exact(output)} tokens
                  {tr('。达到阈值时，先尝试清理旧工具结果。仍超线时，会用摘要替代较早的对话和工具记录。')}
                </p>
                <p>
                  {tr(
                    '上下文用量涵盖对话历史。每一步还有单独的输出上限，实际可用量会随输入大小变化。整理历史无法补回已截断的输出。'
                  )}
                </p>
                <p>
                  {tr('通常保留最近约 16% 的消息预算，约')}{' '}
                  {exact(Math.floor((proposed - (adaptive ? 0 : output)) * 0.16))} tokens
                  {tr('。如服务报告窗口溢出，可能跳过常规阈值并保留更少内容。')}
                </p>
                <p>
                  {tr(
                    '每次摘要最多生成 4,096 tokens，可能多次请求并计费。摘要会遗漏细节，也可能失败。请另存重要资料。'
                  )}
                </p>
              </details>
              {valid && tokens >= compact && (
                <p className="ag-route-note">{tr('当前用量已达到新阈值。下一次请求可能先压缩对话。')}</p>
              )}
              {locked && <p>{tr('执行中仅可查看。任务结束后可修改设置。')}</p>}
              {(error || unsupported || !valid) && (
                <p role="alert">
                  {error ||
                    (unsupported
                      ? tr('请选择仍然可用的推理强度。')
                      : tr('请输入 8192 至 ') + exact(full) + tr(' 之间的整数。'))}
                </p>
              )}
            </>
          )}
          {confirm && (
            <p role="status" className="ag-route-note" id="ag-compaction-scope">
              {tr(
                '即使你已为下一条消息另作选择，压缩仍可能沿用上次回复的模型和分组。压缩会用摘要替代较早的上下文，并可能产生模型费用。未保存的设置不会使用。'
              )}
            </p>
          )}
          {confirm && warned && (
            <p role="alert">{tr('上一条消息仍可能送达。确认后会另外发起压缩请求，可能多一次计费。')}</p>
          )}
          <footer>
            {confirm ? (
              <button type="button" disabled={busy} onClick={() => ask(false)}>
                {tr('取消')}
              </button>
            ) : !employee ? (
              <button
                type="button"
                onClick={() => {
                  limit('')
                  pin('')
                  choose('')
                }}
                disabled={busy || locked}
              >
                {tr('恢复默认')}
              </button>
            ) : null}
            <div>
              <button
                type="button"
                className={confirm ? 'ag-compact ag-apply' : 'ag-compact'}
                aria-describedby={confirm ? 'ag-compaction-scope' : undefined}
                title="/compact"
                disabled={busy || locked || !tokens || !session}
                onClick={compactNow}
              >
                {compacting ? tr('正在压缩…') : confirm ? tr('确认压缩') : tr('立即压缩')}
              </button>
              {!confirm && (!employee || options.length > 0 || initial) && (
                <button type="submit" className="ag-apply" disabled={busy || locked || !valid || unsupported}>
                  {tr('应用')}
                </button>
              )}
            </div>
          </footer>
        </form>
      </dialog>
    )
  }
  return function Context({ agSession: id, models }) {
    const p = useProfile(),
      run = useRun(id)
    const directory = useSyncExternalStore(
      useCallback(cb => models.store.subscribe(cb), [models]),
      () => models.store.getSnapshot()
    )
    const session = scope.sessions.binding(id)?.session
    const channel = session?.projections.faceOf('contextPressure')
    const running = useSyncExternalStore(
      useCallback(cb => session?.subscribe(cb) ?? skip, [session]),
      () => !!session?.getSnapshot()?.running
    )
    const pressure = useSyncExternalStore(
      useCallback(cb => channel?.subscribe(cb) ?? skip, [channel]),
      () => channel?.getSnapshot()
    )
    const [open, show] = useState(false)
    const pressureTrigger = useRef(null)
    const [syncing, setSyncing] = useState(false)
    const [syncResult, setSyncResult] = useState(null)
    const request = useRef(false)
    const assigned = employee && p?.groups.length === 1 ? p.groups[0] : undefined
    let blocked = employee?.notice(p, directory)
    if (employee && !assigned && !blocked) blocked = tr('无法读取模型目录，请刷新后重试。')
    let route
    if (employee) {
      if (!blocked && assigned) route = { group: assigned.groupId }
    } else if (p) route = sessionRoute(p, directory.current)
    const grant = route && p.groups.find(g => g.groupId === route.group)
    const refresh = async () => {
      if (request.current) return
      request.current = true
      setSyncing(true)
      try {
        if (employee) await employee.refresh()
        else await parts.catalog.sync(grant?.linked ? grant.groupId : undefined)
        if (directory.status === 'error' && models.store.getSnapshot() === directory) await models.load()
        const next = parts.catalog.current()
        const synced = next?.groups.find(g => employee || g.groupId === grant?.groupId)
        setSyncResult({
          profile: next,
          ok: !!synced?.linked && !synced.needsVerification && !synced.stale && !synced.paused
        })
      } catch {
        // Never start a turn after this read, including on reconnect.
        setSyncResult({ profile: parts.catalog.current(), ok: false })
      } finally {
        request.current = false
        setSyncing(false)
      }
    }
    const checkQuote =
      grant?.quoteIssue &&
      grant.needsVerification &&
      !grant.paused &&
      !grant.stale &&
      !route.issue &&
      directory.status !== 'error'
    const retry = (
      <button
        type="button"
        className="ag-sync-models"
        disabled={syncing}
        aria-busy={syncing}
        title={tr('刷新这个分组的可用模型')}
        onClick={refresh}
      >
        <Icon name="refresh" size={15} />
        <span role="status" className={checkQuote ? 'ag-attention ag-quote-check' : undefined}>
          {syncing
            ? tr('正在同步…')
            : checkQuote
              ? tr('报价未确认。保留原选择，点击同步。')
              : !syncResult || syncResult.profile !== p
                ? tr('同步')
                : syncResult.ok
                  ? tr('已同步')
                  : tr('同步失败，重试')}
        </span>
      </button>
    )
    useEffect(() => {
      if (blocked) show(false)
    }, [blocked])
    useEffect(() => {
      if (!open) return
      return () => pressureTrigger.current?.focus()
    }, [open])
    if (blocked)
      return (
        <div className="ag-context ag-missing-route" role="status">
          <span>{blocked}</span>
          {p && retry}
        </div>
      )
    const stale = grant?.stale
    const model =
      route && !route.issue && p.catalogs[route.group]?.find(m => m.id === directory.current?.model)
    // DSH's block reason is a placeholder. An existing draft covers it,
    // so keep the route and action visible above the read-only editor too.
    if (
      route?.issue !== 'group' &&
      (stale || grant?.paused || route?.issue === 'model' || directory.status === 'error')
    )
      return (
        <div className="ag-context ag-missing-route" role="status">
          <span>
            <b dir="auto">{directory.current?.model}</b> ·{' '}
            {grant?.paused
              ? tr('分组已暂停')
              : stale
                ? tr('分组授权已变化，请核对分组和模型。')
                : directory.status === 'error'
                  ? tr('无法读取模型目录，请刷新后重试。')
                  : tr('原模型已不在当前目录中。请为本次会话选择其他模型。')}
          </span>
          {retry}
        </div>
      )
    if (
      !(open && model) &&
      (directory.pending || directory.status === 'selecting' || directory.status === 'loading')
    )
      return (
        <div className="ag-context" role="status" aria-busy="true">
          <span>
            {directory.pending ? tr('正在切换模型…') : tr('正在同步…')} <bdi>{directory.pending?.model}</bdi>
          </span>
          {retry}
        </div>
      )
    if (!model || directory.routable === false) return <div className="ag-context">{retry}</div>
    const tokens = pressureValue(pressure),
      { window: total, compact } = contextBudget(model, p.catalogs[route.group])
    const effort = directory.current?.reasoningEffort
    const label = effort || model.defaultEffort ? effortName(effort ?? model.defaultEffort) : tr('默认')
    const percent =
      tokens === undefined
        ? ''
        : tokens > 0 && tokens < total / 100
          ? '<1%'
          : Math.round((tokens * 100) / total) + '%'
    const help =
      model.id +
      ' · ' +
      tr('上下文 · ') +
      contextEstimate(tokens, total, exact) +
      tr(' tokens · 自动压缩 ') +
      exact(compact) +
      ' (~' +
      Math.round((100 * compact) / total) +
      '%)' +
      tr(' · 推理强度 ') +
      label
    return (
      <div className="ag-context" data-ag-context="">
        {employee && p.changed.has(model.id) && (
          <span role="status" className="ag-attention">
            {tr('费率已更新，请核对。')}
          </span>
        )}
        {!!p.modelMemory?.[route.group]?.preferences?.some(
          item =>
            item.id === model.id &&
            ((item.cap && item.cap !== model.cap && item.cap !== model.context) ||
              (item.childEffort && item.childEffort !== model.childEffort))
        ) && (
          <span className="ag-attention" role="status">
            {tr('已保存的上下文或子智能体设置不可用，请核对。')}
          </span>
        )}
        {!allowedEffort(model, effort) ? (
          <span role="status" className="ag-attention">
            {tr('原推理强度已不在本组可选范围内。请调整强度或选择其他模型。')}
          </span>
        ) : (
          <Tooltip side="top" delayMs={340} portal label={help}>
            <button
              className="ag-pressure"
              aria-label={tr('推理与上下文')}
              aria-description={help}
              aria-haspopup="dialog"
              aria-expanded={open}
              ref={pressureTrigger}
              onClick={() => show(true)}
              type="button"
            >
              <Icon name="context" size={15} />
              <span className="ag-context-title">{tr('上下文')}</span>
              <span>{contextEstimate(tokens, total)}</span>
              {percent && <span className={tokens >= compact ? 'ag-attention' : ''}>{percent}</span>}
              <span className="ag-threshold">
                {tr('自动压缩')} {tokenNumber(compact)}
              </span>
            </button>
          </Tooltip>
        )}
        <button
          type="button"
          className="ag-effort"
          onClick={() => show(true)}
          title={help}
          aria-label={tr('推理强度 · ') + label}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <Icon name="effort" size={15} />
          <span className="ag-context-title">{tr('推理')}</span>
          <span>{label}</span>
          <Icon name="down" size={12} />
        </button>
        {retry}
        {open && (
          <Form
            key={JSON.stringify([id, route.group, model.id])}
            profile={p}
            model={model}
            group={route.group}
            models={models}
            initial={effort}
            tokens={tokens}
            pressure={pressure}
            id={id}
            session={session}
            locked={running || (!!run && !run.done)}
            onClose={() => show(false)}
          />
        )}
      </div>
    )
  }
}
