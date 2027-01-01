import { tr } from '../i18n.ts'
import { pictureControls } from './pictures.jsx'
import { resumeDraft, watchDraftHolds } from './drafts.ts'
import { sessionLibrary } from './library.jsx'
import { allowedEffort } from '../capabilities.ts'
import { contextControls } from './context.jsx'
import { recoveryControls } from './recovery.jsx'
import { reviewUsage } from './review-usage.jsx'
import { heldDraftControls } from './held-drafts.mjs'
import { installApproval } from './approval.jsx'
import {
  applied,
  blankDefault,
  holdComposer,
  projected,
  sessionRoute,
  watchSelection
} from './session-route.ts'

// DSH owns the session, draft, chips, attachments and native subagents.
// AG contributes account/model selection and local discovery controls only.
export function composer(React, api, read, parts, scope, Tooltip) {
  const { createElement: h, useState, useRef, useEffect, useCallback, useSyncExternalStore } = React
  const { Icon, GroupDialog, useProfile } = parts
  const useRun = () => undefined
  const { Button: SessionButton, Branch } =
    api.employee === true ? {} : sessionLibrary(React, api, read, parts, scope, Tooltip, useRun)
  scope.effect(() => watchDraftHolds(scope.sessions?.list, api.draftHolds))
  installApproval({ React, api, read, scope, useRun })
  function inputFor(id) {
    const actx = scope.sessions.scope(id)
    return actx ? scope.conversation.input.for(actx) : undefined
  }
  function Studio({ agSession: id, models }) {
    const employee = parts.employee
    const p = useProfile(),
      progress = useRun(id)
    const [open, setOpen] = useState(null),
      [loading, setLoading] = useState(false)
    const groupGeneration = useRef(0)
    const groupTrigger = useRef(null)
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
      else if (
        !issue &&
        ((tuning?.cap && tuning.cap !== prior.cap && tuning.cap !== prior.context) ||
          (tuning?.childEffort && tuning.childEffort !== prior.childEffort))
      )
        issue = 'tuning'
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
      if (
        !p ||
        !issue ||
        expired ||
        grant?.paused ||
        running ||
        open ||
        loading ||
        attempted.current === models
      )
        return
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
      queueMicrotask(() => groupTrigger.current?.focus())
    }
    const show = async mode => {
      if (loading || !p || changing || employee) return
      setError('')
      setLoading(true)
      try {
        if (mode === 'group') {
          setOpen({ mode, generation: ++groupGeneration.current })
          return
        }
      } catch (e) {
        setError(e.message)
        inputFor(id)?.notify('error', e.message)
      } finally {
        setLoading(false)
      }
    }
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
        directory.status === 'ready' &&
        !directory.pending &&
        directory.groups.some(g => g.id === provider && g.models.some(m => m.id === model))
      if (!available) throw Error(tr('分组或模型不可用，请先同步再试。'))
      const preference = live.profile.modelMemory?.[group]?.preferences?.find(item => item.id === model)
      // Re-applying this session's exact route preserves its explicit effort.
      const prior = directory.current
      const effort =
        prior?.provider === provider && prior.model === model
          ? prior.reasoningEffort
          : (preference?.effort ?? undefined)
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
      if (!selected || models.generation !== generation || !applied(models.store.getSnapshot(), target))
        throw Error(tr('当前模型已更改，请重新打开设置。'))
      await read(
        api.rememberModel({
          group,
          model,
          sequence: next.profile.catalogSequence,
          category: next.entry.vendorId ?? null
        })
      )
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
              ref={groupTrigger}
              className={issue ? 'ag-route-attention' : undefined}
            >
              <Icon name="group" />
              <span className="ag-cut">{groupName ?? tr('分组')}</span>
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
  const { Pending, Recovery } = recoveryControls(React, scope, api, Icon, inputFor, useRun)
  function Header({ agSession: id }) {
    return (
      <div className="ag-composer ag-chat-actions">
        {SessionButton && <SessionButton id={id} />}
        <Pending key={id} id={id} />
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
  const ReviewUsage = reviewUsage(React, api, scope, Tooltip)
  scope.slots.inject('conversation.composer.dock', () =>
    scope.slots.register(
      {
        name: 'conversation.composer.dock',
        id: 'ag-review-usage',
        order: 2,
        inject: id => ({ agSession: id })
      },
      ReviewUsage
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
}
