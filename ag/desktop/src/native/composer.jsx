import { tr, englishUI } from '../i18n.ts'
import { pictureControls } from './pictures.jsx'
import { resumeDraft, watchDraftHolds } from './drafts.ts'
import { sessionLibrary } from './library.jsx'
import { allowedEffort } from '../capabilities.ts'
import { contextControls } from './context.jsx'
import { attention } from '../graph-audit.ts'
import { recoveryControls } from './recovery.jsx'
import { heldDraftControls } from './held-drafts.mjs'
import { installApproval } from './approval.jsx'
import { applied, blankDefault, holdComposer, projected, sessionRoute, watchSelection } from './session-route.ts'

// The official command claim and the editable canvas share the same Session.
// Keep an existing draft, chips and attachments intact. Applying never sends.
export function composer(React, api, read, parts, scope, Tooltip, createLimits) {
  const { createElement: h, useState, useRef, useEffect, useCallback, useSyncExternalStore } = React
  const { Icon, GroupDialog, useProfile } = parts
  const { view, Button: SessionButton, Branch } =
    api.employee === true ? {} : sessionLibrary(React, api, read, parts, scope, Tooltip, useRun)
  const saved = new Map(),
    updates = new Set(),
    visibleDocks = new Set()
  const stopping = new Map()
  const runUpdate = event => {
    const last = saved.get(event.session)
    if (last?.command === event.command && last.done) return
    if (last && last.command !== event.command && event.done && !last.done) return
    if (last?.command !== event.command || event.done) stopping.delete(event.session)
    if (!last && !event.done && saved.size >= 32) {
      for (const [k, data] of saved)
        if (data.done) {
          saved.delete(k)
          break
        }
    }
    saved.set(event.session, event)
    for (const refresh of updates) refresh()
  }
  scope.effect(() => api.onRun(runUpdate))
  scope.effect(() => watchDraftHolds(scope.sessions?.list, api.draftHolds))
  const subscribe = fn => {
    updates.add(fn)
    return () => updates.delete(fn)
  }
  function useRun(id) {
    return useSyncExternalStore(subscribe, () => saved.get(id))
  }
  installApproval({ React, api, read, scope, useRun })
  function inputFor(id) {
    const actx = scope.sessions.scope(id)
    return actx ? scope.conversation.input.for(actx) : undefined
  }
  // Keep execution-map navigation in DSH without mounting the personal
  // library (pins, handoff, import and branching).
  async function viewRunSession(target, parent) {
    if (view) return view(target, parent)
    try {
      const { sessions, uiWorkspace } = scope
      if (!sessions.list.getSnapshot().byId[target]) await sessions.refreshProjections(parent)
      if (!sessions.list.getSnapshot().byId[target]) await sessions.refresh()
      const entry = sessions.list.getSnapshot().byId[target]
      const address = sessions.subagentAddress(target)
      if (!entry || (entry.origin === 'subagent' && !address)) throw Error()
      uiWorkspace.openSession(address ?? target)
    } catch {
      inputFor(parent)?.notify('error', tr('找不到此会话。请刷新列表或检查它是否已归档。'))
    }
  }
  async function claim(id, graph) {
    const input = inputFor(id)
    const state = input?.state.getSnapshot()
    if (!state) throw Error(tr('当前会话已切换，请返回原会话。'))
    if (state.claim?.name === 'ag') return
    if (state.phase !== 'plain' || state.draft.trimStart().startsWith('/'))
      throw Error(tr('布局已保存。请先完成输入框中已有的命令，然后输入 /ag 和任务。'))
    const target = scope.sessions.scope(id)
    const actual =
      target && (await scope.inputTriggers.sessionOf(target)?.resolveClaim('/ag', AbortSignal.timeout(8000)))
    if (!actual) throw Error(tr('指挥命令尚未就绪，请稍后重试。'))
    const command = {
      ...actual,
      hint: tr('输入任务，使用这张画布 · ') + graph.nodes.length + tr(' 步', graph.nodes.length)
    }
    if (!input.beginCommand(command, { start: 0, end: 0, draftRev: state.draftRev }))
      throw Error(tr('布局已保存。输入框正在更新，请在当前任务前输入 /ag 。'))
  }
  function Island({ options }) {
    const ref = useRef(null)
    useEffect(() => AGStudio.editor(ref.current, AG_SHADOW, options), [options])
    return <div className="ag-island" ref={ref} />
  }
  function Studio({ agSession: id, models }) {
    const employee = parts.employee
    const p = useProfile(),
      progress = useRun(id)
    const [open, setOpen] = useState(null),
      [loading, setLoading] = useState(false)
    const groupGeneration = useRef(0)
    const [scopeError, setError] = useState('')
    useEffect(() => {
      const input = inputFor(id)
      if (!input) return
      return resumeDraft(
        input,
        () => read(api.unsent(id)),
        text => read(api.unsent(id, text)),
        () => input.notify('error', tr('未能保存本机草稿，请在关闭窗口前自行保留文字。')),
        { id, status: api.draftStatus, settled: api.draftSettled }
      )
    }, [id])
    const directory = useSyncExternalStore(
      useCallback(cb => models.store.subscribe(cb), [models]),
      () => models.store.getSnapshot()
    )
    const running = progress && !progress.done
    const changing = !!directory.pending || directory.status === 'selecting'
    React.useLayoutEffect(
      () => watchSelection(models.store, scope.conversation.blocks, id, tr('正在同步…')),
      [models, id]
    )
    const route = employee
      ? { group: p?.groups[0]?.groupId, model: directory.current?.model }
      : p && sessionRoute(p, directory.current)
    const { group, model } = route ?? {}
    const grant = p?.groups.find(g => g.groupId === group)
    const expired = grant?.stale
    const prior = p?.catalogs[group]?.find(m => m.id === directory.current?.model)
    const unsupported = prior && !allowedEffort(prior, directory.current?.reasoningEffort)
    const tuning = prior && !employee && p.modelMemory?.[group]?.preferences?.find(row => row.id === prior.id)
    let issue = route?.issue
    if (issue !== 'group') {
      if (grant?.paused) issue = 'paused'
      else if (expired) issue = 'stale'
      else if (!issue && directory.routable === false) issue = 'missing'
      else if (!issue && unsupported) issue = 'effort'
      else if (!issue && ((tuning?.cap && tuning.cap !== prior.cap && tuning.cap !== prior.context) ||
        (tuning?.childEffort && tuning.childEffort !== prior.childEffort))) issue = 'tuning'
    }
    function routeNotice() {
      if (changing) return [tr('正在切换模型…'), tr('正在切换模型…')]
      if (directory.status === 'loading' || !p) return [tr('正在同步…'), tr('正在同步…')]
      const blocked = employee?.notice(p, directory)
      if (blocked) return [undefined, blocked]
      switch (issue) {
        case 'group':
          return [tr('重选分组'), tr('原分组未获本次授权。请为当前会话选择可用分组和模型。')]
        case 'paused':
          return [tr('分组已暂停'), tr('分组已暂停')]
        case 'stale':
          return [tr('载入分组'), tr('分组授权已变化，请核对分组和模型。')]
        case 'connect':
          return [tr('载入分组'), tr('当前分组尚未开通，请先载入模型或切换分组。')]
        case 'tuning':
          return [route.name, tr('已保存的上下文或子智能体设置不可用，请核对。')]
        case 'effort':
          return [tr('重选模型'), tr('原推理强度已不在本组可选范围内。请调整强度或选择其他模型。')]
        case 'model':
          return [tr('重选模型'), tr('原模型已不在当前目录中。请为本次会话选择其他模型。')]
        case 'missing':
          return [tr('重选模型'), tr('当前会话没有可用的模型，请重新选择。')]
        default:
          return [route?.name, '']
      }
    }
    const [groupName, guidance] = routeNotice()
    React.useLayoutEffect(() => {
      if (guidance) {
        // Context owns the visible retry action. The native placeholder
        // must not duplicate the expiry notice or replace draft content.
        const reason = expired || p?.reason === 'changed' ? '' : guidance
        return holdComposer(scope.conversation.blocks, id, reason)
      }
    }, [id, guidance, expired, p?.reason])
    const attempted = useRef(null)
    useEffect(() => {
      if (employee) return
      if (!p || !issue || expired || grant?.paused || running || open || loading || attempted.current === models) return
      const input = inputFor(id)
      const next = blankDefault(
        p,
        route,
        directory,
        scope.sessions.binding(id)?.session.getSnapshot(),
        input?.state.getSnapshot(),
        scope.sessions.subagentAddress(id) !== undefined
      )
      if (!next || directory !== models.store.getSnapshot()) return
      attempted.current = models
      void models
        .select(next)
        .then(result => {
          if (result?.ok)
            input?.notify(
              'info',
              tr('本次只授权了一个分组，空白会话已选用 ') + route.name + ' · ' + next.model + tr('。')
            )
          else input?.notify('error', guidance)
        })
        .catch(() => input?.notify('error', guidance))
    }, [id, models, p, directory, issue, expired, grant?.paused, running, open, loading])
    const close = () => {
      setOpen(null)
      queueMicrotask(() => inputFor(id)?.focus())
    }
    const show = async mode => {
      if (loading || !p || (mode !== 'run' && changing)) return
      if (employee && mode !== 'run' && (mode !== 'canvas' || guidance)) return
      setError('')
      setLoading(true)
      try {
        if (mode === 'group') {
          setOpen({ mode, generation: ++groupGeneration.current })
          return
        }
        const settings = await read(api.session(id, mode === 'canvas'))
        if (employee && mode === 'canvas') {
          const active = employee.current()
          if (!directory.current || !applied(models.store.getSnapshot(), directory.current) ||
              active?.groups[0]?.groupId !== group || employee.notice(active, directory))
            throw Error(tr('分组、模型或费率已更新。请刷新并核对后再试。'))
          if (settings.graph?.nodes.some(n => n.wallet !== group)) throw Error(tr('此设备无权使用该分组。'))
        }
        const trace = mode === 'run' ? await read(api.trace(id, true)) : null
        if (mode === 'run' && !trace?.flow) throw Error(tr('尚未记录此会话的执行图。'))
        if (mode === 'run' && progress && progress.command !== trace.summary?.command)
          throw Error(tr('本次执行图尚不可用。'))
        setOpen({
          mode,
          id,
          api,
          read,
          profile: p,
          catalog: parts.catalog,
          employee,
          settings,
          createLimits,
          group,
          model,
          progress: trace?.summary ?? progress,
          trace,
          close,
          viewSession: target => {
            close()
            void viewRunSession(target, id)
          },
          images: false,
          arm: graph => claim(id, graph)
        })
      } catch (e) {
        setError(e.message)
        inputFor(id)?.notify('error', e.message)
      } finally {
        setLoading(false)
      }
    }
    useEffect(() => {
      const receive = e => {
        if (e.detail === id) void show('run')
      }
      window.addEventListener('ag:view-run', receive)
      return () => window.removeEventListener('ag:view-run', receive)
    })
    useEffect(() => {
      let mounted = true
      void read(api.trace(id, false))
        .then(reply => {
          if (mounted && reply?.summary && !saved.has(id)) runUpdate(reply.summary)
        })
        .catch(() => {})
      return () => {
        mounted = false
      }
    }, [id])
    // Starting a session is not a request to discover new upstream models.
    // Sign-in hydrates the assigned catalogue. Only Sync requests updates.
    if (!p) return null
    // Invalidate on dismissal itself, before React unmounts the old picker.
    const isOpen = () => open.generation === groupGeneration.current
    const closeGroup = () => {
      if (!isOpen()) return
      groupGeneration.current++
      close()
    }
    const apply = async (group, model, current) => {
      await models.load()
      const live = current()
      if (!live) return
      const provider = 'ag-' + group
      const directory = models.store.getSnapshot()
      // A superseding catalogue load can still expose the previous groups.
      const available =
        directory.status === 'ready' && !directory.pending &&
        directory.groups.some(g => g.id === provider && g.models.some(m => m.id === model))
      if (!available) throw Error(tr('分组或模型不可用，请先同步再试。'))
      const preference = live.profile.modelMemory?.[group]?.preferences?.find(item => item.id === model)
      // Re-applying this session's exact route preserves its explicit effort.
      const prior = directory.current
      const effort = prior?.provider === provider && prior.model === model
        ? prior.reasoningEffort : preference?.effort ?? undefined
      if (!allowedEffort(live.entry, effort))
        throw Error(tr('原推理强度已不在本组可选范围内。请调整强度或选择其他模型。'))
      const target = { provider, model, ...(effort ? { reasoningEffort: effort } : {}) }
      const selecting = models.select(target)
      const generation = models.generation
      const result = await selecting
      if (!result?.ok) throw Error(tr('分组或模型不可用，请先同步再试。'))
      const selected = await projected(models, generation, target)
      const next = current()
      if (!next) return
      if (!selected || models.generation !== generation || !applied(models.store.getSnapshot(), target)) throw Error(tr('当前模型已更改，请重新打开设置。'))
      await read(api.rememberModel({
        group, model, sequence: next.profile.catalogSequence, category: next.entry.vendorId ?? null
      }))
    }
    return (
      <div className="ag-composer" role="group" aria-label={tr('AG 会话工具')}>
        {!employee && (
          <Tooltip
            side="top"
            delayMs={420}
            portal
            label={guidance || tr('会话分组 · ') + (groupName ?? tr('选择分组'))}
          >
            <button
              type="button"
              onClick={() => show('group')}
              disabled={loading || !!running || changing}
              aria-label={tr('本次会话分组')}
              aria-description={guidance || groupName}
              aria-haspopup="dialog"
              aria-expanded={open?.mode === 'group'}
              className={issue ? 'ag-route-attention' : undefined}
            >
              <Icon name="group" />
              <span className="ag-cut">{groupName ?? tr('分组')}</span>
            </button>
          </Tooltip>
        )}
        <Tooltip side="top" delayMs={420} portal label={running ? tr('查看执行图') : tr('指挥画布 · /ag')}>
          <button
            type="button"
            className={running ? 'ag-live' : ''}
            disabled={loading || (!running && (changing || (!!employee && !!guidance)))}
            onClick={() => show(running ? 'run' : 'canvas')}
            aria-label={tr('指挥画布')}
          >
            <Icon name="graph" />
            <span>{running ? tr('执行图') : englishUI() ? tr('指挥图') : tr('指挥画布')}</span>
          </button>
        </Tooltip>
        {!employee && (
          <Tooltip side="top" delayMs={420} portal label={tr('会话与全局记忆')}>
            <button
              type="button"
              disabled={loading}
              onClick={() => show('memory')}
              aria-label={tr('会话与全局记忆')}
            >
              <Icon name="memory" />
            </button>
          </Tooltip>
        )}
        {!employee && open?.mode === 'group' ? (
          <GroupDialog
            key={open.generation}
            profile={p}
            session={{
              group,
              model: issue === 'group' ? '' : (directory.current?.model ?? model),
              guidance,
              withdrawn: issue === 'model' || issue === 'group'
            }}
            isOpen={isOpen}
            onSelect={apply}
            onClose={closeGroup}
          />
        ) : open ? (
          <Island options={open} />
        ) : null}
        {scopeError && (
          <button
            type="button"
            className="ag-scope-error"
            title={scopeError}
            aria-label={tr('关闭')}
            aria-description={scopeError}
            onClick={() => setError('')}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    )
  }
  const { Pending, Recovery, usePending } = recoveryControls(React, scope, api, Icon, inputFor, useRun)
  function Stop({ id, command }) {
    const state = useSyncExternalStore(subscribe, () => stopping.get(id))
    const busy = state === 'pending'
    const label = busy ? tr('停止中') : state === 'failed' ? tr('重试停止') : tr('停止')
    async function stop() {
      if (stopping.get(id) === 'pending' || saved.get(id)?.command !== command || saved.get(id)?.done) return
      stopping.set(id, 'pending')
      for (const update of updates) update()
      try {
        await read(api.stop(id, command))
      } catch (e) {
        if (saved.get(id)?.command !== command || saved.get(id)?.done) return
        stopping.set(id, 'failed')
        for (const update of updates) update()
        inputFor(id)?.notify('error', e.message)
      }
    }
    return (
      <button type="button" aria-disabled={busy} aria-busy={busy} aria-label={state ? label : tr('停止指挥任务')} onClick={stop}>
        <Icon name="stop" />
        {label}
      </button>
    )
  }
  // The parent also needs a cancel path during native pending interactions.
  function Header({ agSession: id }) {
    const progress = useRun(id)
    // The native takeover keeps the fallback mounted at zero height.
    // Presence in visibleDocks alone cannot tell us if Stop can be reached.
    const pending = usePending(id)
    const visible = useSyncExternalStore(subscribe, () => visibleDocks.has(id))
    return (
      <div className="ag-composer ag-chat-actions">
        {SessionButton && <SessionButton id={id} />}
        <Pending key={id} id={id} graph={progress && !progress.done} />
        {progress && !progress.done && (!visible || pending) && <Stop id={id} command={progress.command} />}
      </div>
    )
  }
  function Dock({ agSession: id }) {
    useEffect(() => {
      visibleDocks.add(id)
      for (const refresh of updates) refresh()
      return () => {
        visibleDocks.delete(id)
        for (const refresh of updates) refresh()
      }
    }, [id])
    const progress = useRun(id)
    const [hidden, dismiss] = useState('')
    const pending = usePending(id)
    if (pending || !progress || progress.command === hidden || !progress.rows.length) return null
    const done = progress.rows.filter(row => row.state === 'done').length
    const count = progress.rows.reduce((n, row) => n + row.steps, 0)
    const delegates = progress.rows.reduce((n, row) => n + (row.delegates ?? 0), 0)
    const notStarted = progress.done && !!progress.error && count === 0
    const explanation = progress.done && progress.error !== progress.phase && typeof progress.error === 'string'
      ? progress.error : ''
    const limited = progress.rows.some(row => attention(row.audit))
    const launch = () => window.dispatchEvent(new CustomEvent('ag:view-run', { detail: id }))
    return (
      <div
        className={'ag-progress' + (progress.error || progress.storageError || limited ? ' ag-warning' : '')}
      >
        <button
          onClick={launch}
          type="button"
          disabled={notStarted}
          aria-label={
            notStarted
              ? tr('未启动，未发出模型请求')
              : tr('查看执行图') + (progress.storageError ? ' · ' + tr('执行图未保存') : '')
          }
          title={explanation || (
            notStarted
              ? tr('本次任务未启动')
              : progress.storageError ||
                (limited ? tr('有操作受限或委派未完成，查看执行图') : tr('查看执行图')))
          }
        >
          <Icon name="graph" />
          <span>
            {progress.phase === 'failed'
              ? tr('失败')
              : progress.phase === 'stopped'
                ? tr('已停止')
                : progress.done
                  ? limited
                    ? tr('需核对')
                    : tr('已完成')
                  : tr('指挥中')}{' '}
            · {done}/{progress.rows.length} {tr('步', progress.rows.length)}
          </span>
        </button>
        <progress value={done} max={progress.rows.length} />
        {progress.storageError && <span title={progress.storageError}>{tr('执行图未保存')}</span>}
        <span>
          {count} {tr('次请求', count)}
        </span>
        {delegates > 0 && (
          <span className="ag-delegates" title={tr('图中步骤另外委派的原生子智能体')}>
            {delegates} {tr('个子智能体', delegates)}
          </span>
        )}
        {explanation && explanation !== progress.storageError && <small role="status">{explanation}</small>}
        {progress.done ? (
          <button type="button" aria-label={tr('收起执行进度')} onClick={() => dismiss(progress.command)}>
            <Icon name="close" />
          </button>
        ) : (
          <Stop id={id} command={progress.command} />
        )}
      </div>
    )
  }
  if (Branch)
    scope.slots.inject('conversation.input.dock', () =>
      scope.slots.register(
        {
          name: 'conversation.input.dock',
          id: 'ag-branch',
          order: 26,
          inject: id => ({ agSession: id })
        },
        Branch
      )
    )
  scope.slots.inject('conversation.input.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'ag-recovery',
        order: 7,
        inject: id => ({ agSession: id })
      },
      Recovery
    )
  )
  const HeldDrafts = heldDraftControls(React, scope, inputFor)
  scope.slots.inject('conversation.input.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'ag-held-input',
        order: 8,
        inject: id => ({ agSession: id })
      },
      HeldDrafts
    )
  )
  const PictureOptions = pictureControls(React, parts, scope)
  scope.slots.inject('conversation.input.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'ag-picture-options',
        order: 33,
        inject: id => ({ agSession: id, models: scope.modelDirectories.directoryFor(id) })
      },
      PictureOptions
    )
  )
  const Context = contextControls(React, api, read, parts, scope, Tooltip, useRun)
  scope.slots.inject('conversation.input.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'ag-context',
        order: 32,
        inject: id => ({ agSession: id, models: scope.modelDirectories.directoryFor(id) })
      },
      Context
    )
  )
  scope.slots.inject('conversation.input.left', () =>
    scope.slots.register(
      {
        name: 'conversation.input.left',
        id: 'ag-studio',
        order: 20,
        inject: id => ({ agSession: id, models: scope.modelDirectories.directoryFor(id) })
      },
      Studio
    )
  )
  scope.slots.inject('conversation.session.header.utilities', () =>
    scope.slots.register(
      {
        name: 'conversation.session.header.utilities',
        id: 'ag-cancel',
        order: 15,
        inject: id => ({ agSession: id })
      },
      Header
    )
  )
  scope.slots.inject('conversation.input.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'ag-steps',
        order: 8,
        inject: id => ({ agSession: id })
      },
      Dock
    )
  )
}
