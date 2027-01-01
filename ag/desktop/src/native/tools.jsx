import { tr, language, onLanguageChange } from '../i18n.ts'
import { deliveryLabels, issues } from '../shared.ts'
import { mainThread } from './threads.ts'
import { environmentView } from './environment.mjs'
import { connectorLabel, connectorStatus } from './connector-status.mjs'
import {
  declinedLinks,
  skillChecked,
  skillChoice,
  skillRequests,
  toggleSkill,
  tooManyLinks
} from './skill-changes.mjs'
import { imageGroupState } from './image-groups.mjs'

const connectorModule = '@deepseek-ai/dsh-client-ui-connectors'
// DSH's Connectors section on the Plugins page, and its ids for an official
// connector and for a server someone added.
const connectorSection = 'connectors'
const officialEntry = name => 'official:' + name
const serverEntry = name => 'server:mcp-server-' + name
const remoteServers = { notion: 'https://mcp.notion.com/mcp', plaud: 'https://mcp.plaud.ai/mcp' }
const offerings = () =>
  [
    ['feishu', tr('飞书')],
    ['wecom', tr('企业微信')],
    ['dingtalk', tr('钉钉')],
    ['tencent-meeting', tr('腾讯会议')],
    ['notion', 'Notion'],
    ['tencent-docs', tr('腾讯文档')],
    ['linear', 'Linear']
  ].map(([id, name]) => ({ id, name, packageName: '@deepseek-ai/dsh-' + id }))
const toolsMenu = () => [
  ['tools', 'skill', tr('管理技能、MCP 和连接器')],
  ['skills', 'skill', tr('查找、链接或停用技能')],
  ['mcp', 'mcp', tr('连接 MCP 服务器或检查状态')],
  ['connectors', 'connector', tr('管理应用与服务连接')],
  ['websearch', 'mcp', tr('检查 MCP 与网页搜索设置')],
  ['notion', 'connector', tr('查看 Notion 连接与授权')],
  ['plaud', 'connector', tr('查看 Plaud 只读连接与授权')],
  ['visuals', 'visual', tr('查看图表、读图和生图能力')]
]
const message = code =>
  ({
    ready: tr('已启用'),
    paused: tr('已停用'),
    held: tr('随插件暂停'),
    disabled: tr('来源已停用'),
    missing: tr('找不到来源'),
    changed: tr('来源已更改，请重新核对'),
    failed: tr('连接失败'),
    connected: tr('已连接'),
    connecting: tr('正在连接'),
    conflict: tr('同名工具已启用'),
    unsupported: tr('此配置需要手动设置'),
    available: tr('未链接'),
    disconnected: tr('连接已断开'),
    retrying: tr('正在重试'),
    installed: tr('已安装'),
    absent: tr('未安装')
  })[code] ?? tr('检查状态')

export function installTools(ctx, React, api, read, parts) {
  const { createElement: h, useState, useEffect, useRef, useSyncExternalStore } = React
  const { Icon, useProfile, catalog } = parts
  let requested = 'skill'
  let manager, skills, sessions
  const status = connectorStatus([connectorModule, ...offerings().map(row => row.packageName)])
  // Only a user action opens a form. Name alone never identifies an account.
  let names = []
  const connectorsReady = () =>
    !!ctx.get('pluginNavigation') &&
    ctx.slots.entries('plugins.section.detail').some(e => e.options.key === connectorSection)
  function openConnector(name) {
    const navigation = ctx.get('pluginNavigation')
    if (!name) navigation.openList()
    else
      navigation.openSection(connectorSection, names.includes(name) ? serverEntry(name) : officialEntry(name))
  }
  function openWebSearch() {
    if (!ctx.slots.entries('plugins.item').some(e => e.options.id === 'web-search')) return false
    const navigation = ctx.get('pluginNavigation')
    navigation?.openItem('web-search')
    return !!navigation
  }
  status.openMcp = name => {
    if (!Object.hasOwn(remoteServers, name)) return
    // Plaud has no official connector. Until someone adds it, the tools panel
    // shows the address to add.
    if (!connectorsReady() || (name === 'plaud' && !names.includes(name))) return open('connectors')
    openConnector(name)
  }
  let reading
  status.inspect = () => {
    if (!manager || reading) return reading
    const active = manager
    const record = status.inventory()
    reading = Promise.all([
      active.listBundles({ names: [connectorModule, ...offerings().map(a => a.packageName)] }),
      active.listPlugins()
    ])
      .then(([list, plugins]) => {
        if (list.ok && plugins.ok && manager === active) record(list.value, plugins.value)
        return list
      })
      .catch(() => null)
      .finally(() => {
        if (manager === active) reading = undefined
      })
    return reading
  }
  ctx.provide('agConnectorStatus', status)
  ctx.on('connection/reset', () => {
    names = []
    reading = undefined
    status.reset()
  })
  ctx.inject(['remote', 'remote.pluginManager'], scope => {
    manager = scope.remote.pluginManager
    scope.effect(() => () => {
      manager = undefined
      status.reset()
    })
  })
  ctx.inject(['sessions', 'remote', 'remote.skills'], scope => {
    skills = scope.remote.skills
    sessions = scope.sessions
    scope.effect(() => () => {
      skills = undefined
      sessions = undefined
    })
  })
  function open(name) {
    const item = toolsMenu().find(x => x[0] === name)
    if (!item) return
    if (name === 'websearch' && openWebSearch()) return { text: '' }
    if (name === 'notion' || name === 'plaud') {
      status.openMcp(name)
      return { text: '' }
    }
    requested = item[1]
    queueMicrotask(() => window.dispatchEvent(new Event('ag-show-tools')))
    return { text: '' }
  }
  ctx.effect(() => {
    const show = () => open('visuals')
    window.addEventListener('ag-show-visuals', show)
    return () => window.removeEventListener('ag-show-visuals', show)
  })
  ctx.inject(['inputTriggers'], scope => {
    const names = new Set(toolsMenu().map(([name]) => name))
    const commands = () => scope.inputTriggers.agSlashSources().find(s => s.name === 'command')
    scope.effect(() =>
      scope.inputTriggers.registerSource({
        name: 'ag-settings',
        trigger: '/',
        agOwns: (_session, name) => names.has(name),
        showGroupTitle: false,
        order: 1,
        async candidates(session, { query, signal }) {
          const q = (query || '').trim().toLowerCase()
          const owner = commands()
          await owner?.agReady(session, signal)
          if (signal.aborted) return []
          return toolsMenu()
            .filter(([name]) => !owner?.agOwns(session, name))
            .filter(
              ([name, , desc]) => name.includes(q) || (/[^a-z]/u.test(q) && desc.toLowerCase().includes(q))
            )
            .sort(([a], [b]) => Number(b === q) - Number(a === q))
            .map(([name, , description]) => ({ name, description }))
        },
        onPick: ({ session, candidate }) =>
          commands()?.agOwns(session, candidate.name) ? undefined : open(candidate.name),
        async matchEnter(session, line, signal) {
          const name = line.trim().slice(1)
          if (!names.has(name) || signal.aborted) return
          const owner = commands()
          await owner?.agReady(session, signal)
          if (!signal.aborted && !owner?.agOwns(session, name)) return open(name)
        }
      })
    )
  })

  // Fresh image consent in the system browser for this account and device.
  // The current sign-in is replaced only after AG confirms the new choice.
  function ImageAccess() {
    const profile = useProfile()
    const pending = profile?.renewal
    const choice = profile?.renewalChoice
    const cancelling = profile?.renewalCancellation
    const [expanded, expand] = useState(false)
    const region = useRef(null)
    const [busy, setBusy] = useState(false)
    const [note, setNote] = useState(null)
    const ticket = useRef(0)
    useEffect(
      () => () => {
        ticket.current++
      },
      []
    )
    async function start(decision) {
      if (busy) return
      const mine = ++ticket.current
      setBusy(true)
      setNote(null)
      try {
        if (cancelling) {
          await read(api.retryCancellation())
          return
        }
        const { groups } = await read(
          decision ? api.chooseRenewal(choice.ticket, decision) : api.renewImages()
        )
        if (!groups) {
          if (mine === ticket.current) {
            expand(false)
            if (decision === 'discard')
              setNote({ role: 'status', text: tr('已放弃本次更新。现有授权保持不变。') })
          }
          return
        }
        if (mine === ticket.current)
          setNote({
            role: 'status',
            text: groups.length
              ? tr('已更新授权。可生图的分组：') + groups.join('  ·  ')
              : tr('已更新授权。当前没有分组开启生图。')
          })
      } catch (e) {
        if (mine === ticket.current) setNote({ role: 'alert', text: e.message })
      } finally {
        if (mine === ticket.current) {
          setBusy(false)
          if (decision) region.current?.focus()
        }
      }
    }
    if (!pending && (choice || cancelling)) {
      const labels = choice && deliveryLabels(choice)
      const paused = choice?.deferred && !expanded
      const decide = (event, decision) => {
        if (event.isTrusted && !busy) void start(decision)
      }
      return (
        <section
          className="ag-tool-set ag-image-access"
          data-ag-set="image-access"
          aria-busy={busy}
          tabIndex={-1}
          ref={region}
          onKeyDown={event => {
            if (choice && !paused && event.key === 'Escape') {
              event.stopPropagation()
              decide(event, 'later')
            }
          }}
        >
          <header>
            <h3>{choice && !paused ? labels.title : tr('生图授权')}</h3>
          </header>
          {cancelling ? (
            <>
              <p role="alert">{issues[cancelling]}</p>
              <button type="button" disabled={busy} onClick={() => void start()}>
                {cancelling === 'cancelCleanup' ? tr('重试清理') : tr('重试取消')}
              </button>
            </>
          ) : paused ? (
            <button type="button" disabled={busy} onClick={() => expand(true)}>
              {labels.review}
            </button>
          ) : (
            <>
              <p role="status">
                {labels.detail} {labels.empty}
              </p>
              {choice.issue && (choice.ready || choice.issue === 'storage') && (
                <p role="alert">{issues[choice.issue]}</p>
              )}
              <div className="ag-tool-controls" key={choice.ticket}>
                <button type="button" disabled={busy} onClick={e => decide(e, 'later')}>
                  {labels.later}
                </button>
                <button type="button" disabled={busy} onClick={e => decide(e, 'discard')}>
                  {labels.discard}
                </button>
                <button
                  type="button"
                  className="ag-primary"
                  disabled={busy}
                  onClick={e => decide(e, choice.ready ? 'continue' : 'check')}
                >
                  {labels.resume}
                </button>
              </div>
            </>
          )}
          {note && <p role={note.role}>{note.text}</p>}
        </section>
      )
    }
    const [before, after] = tr('请在浏览器中核对配对码 {code}，并为需要的分组勾选生图。').split('{code}')
    return (
      <section
        ref={region}
        tabIndex={-1}
        className="ag-tool-set ag-image-access"
        data-ag-set="image-access"
        aria-busy={busy || !!pending}
      >
        <header>
          <h3>{tr('生图授权')}</h3>
          {/* A press must lose its target when the action or renewal changes. */}
          {pending?.saving ? null : pending ? (
            <button
              key={'cancel/' + pending.attempt}
              type="button"
              data-ag-action="cancel-renewal"
              onClick={() => void read(api.cancelRenewal(pending.attempt)).catch(() => {})}
            >
              {tr('取消')}
            </button>
          ) : (
            <button
              key="renew"
              type="button"
              className="ag-primary"
              data-ag-action="renew-images"
              disabled={busy}
              onClick={() => void start()}
            >
              {tr('更新生图授权')}
            </button>
          )}
        </header>
        {!pending ? (
          <p>
            {tr(
              '在浏览器中确认分组，并为需要的分组勾选生图。AG 确认后才替换本机授权；取消或失败时，现有授权和对话保持不变。'
            )}
          </p>
        ) : (
          <p role="status">
            {pending.saving ? (
              tr('正在保存授权更新…')
            ) : pending.waiting ? (
              tr('已确认。当前图片完成后切换授权。')
            ) : choice ? (
              deliveryLabels(choice).working
            ) : pending.code ? (
              <>
                {before}
                <strong className="ag-pairing-code">{pending.code}</strong>
                {after}
              </>
            ) : (
              tr('正在检查 AG 是否支持…')
            )}
          </p>
        )}
        {note && !pending && <p role={note.role}>{note.text}</p>}
      </section>
    )
  }

  function VisualTools({ profile: loaded, shortcuts, change }) {
    // Follow pushed updates, so a renewal finished elsewhere shows here too.
    const profile = useProfile() ?? loaded
    const list = profile?.groups ?? []
    const active = shortcuts.filter(r => r.active).map(r => r.id)
    // A load in progress or its failure, by group. Loading reads model lists only.
    const [loads, setLoads] = useState({})
    const alive = useRef(true)
    useEffect(
      () => () => {
        alive.current = false
      },
      []
    )
    const settle = (id, value) =>
      alive.current &&
      setLoads(current => {
        const next = { ...current }
        if (value) next[id] = value
        else delete next[id]
        return next
      })
    async function load(group, action) {
      const id = group.groupId
      if (loads[id]?.busy) return
      settle(id, { busy: true })
      try {
        if (action === 'connect') await read(api.connect(id))
        else await catalog.sync(id)
        settle(id)
      } catch (e) {
        settle(id, { error: e.message || tr('无法载入分组') })
      }
    }
    const states = list.map(g => [g, imageGroupState(g, profile, loads[g.groupId])])
    const ready = states.some(([, state]) => state.state === 'ready')
    return (
      <div className="ag-visual-tools">
        <section className="ag-tool-set" data-ag-set="previews">
          <header>
            <h3>{tr('聊天内预览')}</h3>
            <button onClick={() => change('skill')}>{tr('管理快捷工作流')}</button>
          </header>
          <ul>
            {[
              ['graph', '/diagram', tr('流程、时序与关系图'), 'Mermaid · SVG'],
              ['plot', '/chart', tr('图表、数据与导出'), 'Chart.js · PNG'],
              ['art', '/image', tr('请求生成图片'), ready ? tr('AG 可用') : tr('需要可生图的分组')]
            ].map(([icon, id, task, description]) => (
              <li key={id} className="ag-tool-row">
                <span className="ag-tool-symbol">
                  <Icon name={icon} />
                </span>
                <div className="ag-tool-main">
                  <div className="ag-tool-title">
                    <strong>{id}</strong>
                    <span title={task}>{task}</span>
                    <small>{active.includes(id.slice(1)) ? description : tr('已停用')}</small>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
        <section className="ag-tool-set" data-ag-set="pictures">
          <header>
            <h3>
              {tr('分组与图片模型')} <small>{list.length}</small>
            </h3>
          </header>
          {!list.length ? (
            <p className="ag-tool-empty">{tr('没有已授权的分组。')}</p>
          ) : (
            <ul>
              {states.map(([g, state]) => {
                const models = profile.catalogs[g.groupId] ?? []
                const vision = models.filter(m => m.images).map(m => m.id)
                const render = g.generation
                const listed = g.linked && !g.paused && !g.stale && !!models.length
                return (
                  <li
                    key={g.groupId}
                    className="ag-visual-group"
                    data-image-access={state.state === 'ready'}
                    data-ag-image-state={state.state}
                  >
                    <div className="ag-tool-title">
                      <strong title={g.group}>{g.group}</strong>
                      <small data-state={state.tone}>{state.label}</small>
                      {state.action && (
                        <button
                          type="button"
                          data-ag-action={'image-' + state.action}
                          disabled={!!loads[g.groupId]?.busy}
                          onClick={() => void load(g, state.action)}
                        >
                          {state.actionLabel}
                        </button>
                      )}
                    </div>
                    {state.detail && <p>{state.detail}</p>}
                    {state.error && <p role="alert">{state.error}</p>}
                    {listed && (
                      <>
                        <div className="ag-visual-list">
                          <span>{tr('读图')}</span>
                          {vision.length > 4 ? (
                            <details>
                              <summary>
                                {vision.length} {tr('个模型')}
                              </summary>
                              {vision.join('  ·  ')}
                            </details>
                          ) : (
                            <span>{vision.join('  ·  ') || tr('没有已知支持的模型')}</span>
                          )}
                        </div>
                        {!!render?.length && (
                          <div className="ag-visual-list">
                            <span>{tr('生图')}</span>
                            <span>{render.join('  ·  ')}</span>
                          </div>
                        )}
                      </>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <p>{tr('读图能力以分组声明为先，缺少声明时参考引擎的同型号记录。')}</p>
        </section>
        <ImageAccess />
      </div>
    )
  }

  // Settings → Tools → Environment. Read-only unless the main process confirms: the switch only
  // asks, and turning a choice on opens a native dialog whose default answer is Cancel. A request
  // makes the switch aria-disabled, not disabled: it keeps keyboard focus through the dialog and
  // after Cancel, Escape, Allow or a refusal, and ignores presses until the request ends. Nothing
  // here moves focus, so a person who has moved on keeps their place.
  function HostEnvironment() {
    const [status, setStatus] = useState(null)
    const [busy, setBusy] = useState(true)
    const [error, report] = useState('')
    const [notice, say] = useState('')
    const [open, expand] = useState('')
    const alive = useRef(false)
    async function run(request, outcome) {
      setBusy(true)
      report('')
      say('')
      try {
        const next = await read(request())
        if (!alive.current) return
        setStatus(next)
        if (outcome && next?.outcome === 'declined') say(tr('已取消，没有更改。'))
        else if (outcome && next?.outcome === 'saved')
          say(next.pending ? tr('已保存，下次启动引擎时生效。') : tr('已保存。'))
      } catch (e) {
        if (alive.current) report(e.message || tr('无法读取环境集成'))
      } finally {
        if (alive.current) setBusy(false)
      }
    }
    useEffect(() => {
      alive.current = true
      void run(() => api.environment())
      return () => {
        alive.current = false
      }
    }, [])
    const { rows, facts, notes: left } = environmentView(status)
    if (!status)
      return (
        <div className="ag-environment" aria-busy={busy}>
          {error ? <p role="alert">{error}</p> : <p role="status">{tr('正在读取环境集成…')}</p>}
          {error && (
            <button
              type="button"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) void run(() => api.environment())
              }}
            >
              <Icon name="refresh" />
              {tr('重试')}
            </button>
          )}
        </div>
      )
    return (
      <div className="ag-environment" aria-busy={busy}>
        <section className="ag-tool-set" data-ag-set="environment">
          <header>
            <h3>{tr('可选集成')}</h3>
          </header>
          <ul>
            {rows.map(row => (
              <li
                key={row.id}
                className="ag-tool-entry"
                data-ag-environment={row.id}
                data-ag-state={row.state}
              >
                <div className="ag-tool-row">
                  <span className="ag-tool-symbol">
                    <Icon name={row.icon} />
                  </span>
                  <div className="ag-tool-main">
                    <div className="ag-tool-title">
                      <strong title={row.title}>{row.title}</strong>
                      <small data-state={row.tone}>{row.label}</small>
                    </div>
                    <button
                      className="ag-tool-info"
                      title={row.summary}
                      aria-expanded={open === row.id}
                      onClick={() => expand(open === row.id ? '' : row.id)}
                    >
                      {row.summary}
                    </button>
                  </div>
                  <div className="ag-tool-actions">
                    {row.control !== 'none' && (
                      <button
                        role="switch"
                        aria-checked={row.checked}
                        aria-label={row.title}
                        title={row.control === 'locked' ? row.label : row.title}
                        aria-disabled={busy || undefined}
                        disabled={row.control === 'locked'}
                        className="ag-tool-switch"
                        onClick={() => {
                          if (!busy) void run(() => api.setEnvironment(row.id, !row.checked), true)
                        }}
                      >
                        <span />
                      </button>
                    )}
                  </div>
                </div>
                {open === row.id && (
                  <div className="ag-tool-expanded">
                    <span>{row.title}</span>
                    {row.facts.map(text => (
                      <p key={text}>{text}</p>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {left.map(text => (
            <p key={text} className="ag-environment-hint" data-ag-hidden={true}>
              {text}
            </p>
          ))}
        </section>
        {status.managed && (
          <p role="note">
            {tr('此账户由主管管理。个人环境集成不可用，启动选项 AG_DESKTOP_HOST_ENV 仍然生效。')}
          </p>
        )}
        {status.choices.some(row => row.state === 'launch') && (
          <p role="note">{tr('启动 AG 时由环境变量 AG_DESKTOP_HOST_ENV 开启的集成不能在这里关闭。')}</p>
        )}
        {status.pending && (
          <p role="note">{tr('更改在下次启动引擎时生效，例如重启 AG 后。正在进行的任务不会中断。')}</p>
        )}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!!facts.length && (
          <section className="ag-tool-set" data-ag-set="engine">
            <header>
              <h3>{tr('当前引擎')}</h3>
            </header>
            <p className="ag-environment-hint">
              {tr('本次引擎启动时交给本机工具的环境：只列名称和数量，不显示具体值。')}
            </p>
            <dl className="ag-environment-facts">
              {facts.map(row => (
                <div key={row.id} data-trouble={!!row.trouble}>
                  <dt>{row.label}</dt>
                  <dd>
                    {row.parts.map((part, n) => (
                      <React.Fragment key={n}>
                        {n > 0 && ' · '}
                        <span data-trouble={part.trouble}>{part.text}</span>
                      </React.Fragment>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}
        <p>
          {tr(
            '只影响此账户在这台设备上启动的本机工具，纯聊天保持隔离。不修改系统设置或 shell 文件，不显示或保存变量值。'
          )}
        </p>
      </div>
    )
  }

  function Tools({ close }) {
    const [profile, setProfile] = useState(null)
    const locale = useSyncExternalStore(onLanguageChange, language)
    const [tab, select] = useState(requested)
    const [data, setData] = useState(null)
    const [nativeSkills, setNative] = useState([])
    useSyncExternalStore(status.subscribe, status.getSnapshot)
    const generation = status.generation()
    const [inventory, setInventory] = useState(null)
    const bundles = inventory?.generation === generation ? inventory.bundles : null
    const [busy, setBusy] = useState(true)
    const [error, report] = useState('')
    const [filter, setFilter] = useState('')
    const [source, from] = useState('all')
    // Staged skill and quick workflow changes, by row key. Nothing is saved before Apply.
    const [staged, stage] = useState(() => new Map())
    const [notice, say] = useState('')
    const [detail, expand] = useState('')
    const [unfolded, showAll] = useState(false)
    const [toolsError, setToolsError] = useState(false)
    const [environment, reloadEnvironment] = useState(0)
    const current = useRef(0)
    const search = useRef(null)
    const panel = useRef(null)
    const client = bundles?.find(b => b.name === connectorModule)
    const panelState = client && status.state(connectorModule, client.enabled)
    const restart = panelState === 'restartOn'
    const unavailable = busy || !manager || !client || !data || data.paused
    async function inspect(ticket) {
      const list = await status.inspect()
      if (ticket === current.current && generation === status.generation())
        setInventory(list?.ok ? { generation, bundles: list.value } : null)
    }
    async function sessionSkills(ticket) {
      const sessionId = mainThread(sessions?.list.getSnapshot() ?? { byId: {} })
      const result = sessionId
        ? await skills?.list({ sessionId }, AbortSignal.timeout(6000)).catch(() => null)
        : null
      if (ticket === current.current) {
        setNative(result?.ok ? result.value.skills : [])
        setToolsError(!!sessionId && !result?.ok)
      }
    }
    // Sends the requests in order and shows the last answer. A declined link review saved
    // nothing: the remaining requests are not sent and the staged choices stay for another look.
    // After a failure part-way, the current list is read again so the page shows what was saved.
    async function load(requests = [{ op: 'list' }]) {
      const revision = ++current.current
      setBusy(true)
      report('')
      say('')
      try {
        let tools,
          failure,
          declined = false
        for (const request of requests) {
          try {
            tools = await read(api.tools(request))
          } catch (e) {
            failure = e
            break
          }
          if (current.current !== revision) return
          if (declinedLinks(request, tools)) {
            declined = true
            break
          }
        }
        if (failure) {
          if (!tools) throw failure
          tools = await read(api.tools({ op: 'poll' }))
        }
        const capabilities = await read(api.profile())
        if (current.current !== revision) return
        if (requests.some(request => request.op !== 'poll'))
          window.dispatchEvent(new Event('ag-tools-changed'))
        names = [...(tools.managed ?? []), ...tools.rows.filter(r => r.kind === 'mcp' && r.running)].map(
          row => row.name
        )
        setData(tools)
        setProfile(capabilities)
        if (declined) say(tr('已取消，没有更改。'))
        else stage(new Map())
        if (requests.some(request => request.op !== 'list')) expand('')
        if (failure) report(failure.message || tr('无法读取工具'))
        await Promise.all([sessionSkills(revision), inspect(revision)])
      } catch (e) {
        if (current.current === revision) report(e.message || tr('无法读取工具'))
      } finally {
        if (current.current === revision) setBusy(false)
      }
    }
    // A reset may strand an old write. Drop its busy state and snapshot
    // without running a new scan. The existing Refresh action reads this Host.
    useEffect(() => {
      current.current++
      setInventory(null)
      setBusy(false)
      report('')
    }, [generation])
    useEffect(() => {
      requested = 'skill'
      void load()
      return () => {
        current.current++
      }
    }, [locale])
    const observing = tab !== 'connector' && data?.rows.some(r => r.kind === tab && r.active)
    useEffect(() => {
      if (busy || !observing) return
      const revision = current.current
      let pending = false
      const interval = setInterval(async () => {
        if (pending) return
        pending = true
        try {
          const tools = await read(api.tools({ op: 'poll' }))
          if (current.current === revision) setData(tools)
        } catch {
        } finally {
          pending = false
        }
      }, 1750)
      return () => clearInterval(interval)
    }, [tab, busy, observing])
    async function connectors(pkg, page) {
      if (unavailable || (!pkg && restart) || generation !== status.generation()) return
      const currentHost = () => generation === status.generation() && panel.current
      setBusy(true)
      report('')
      try {
        const navigation = ctx.get('pluginNavigation')
        if (!manager || !navigation) throw Error()
        if (pkg) {
          close()
          navigation.openBundle(pkg)
          return
        }
        if (!client.enabled) {
          const result = await status.exclusive(
            connectorModule,
            async () => {
              const done = status.switching(connectorModule, true)
              const answer = await manager.setBundleEnabled(connectorModule, true)
              done(answer)
              return answer
            },
            () => null
          )
          if (result === null) {
            if (currentHost()) report(tr('连接器正在切换，请稍候。'))
            return
          }
          if (!currentHost()) return
          if (result?.ok && result.value.application === 'restart-required') {
            setInventory({
              generation,
              bundles: bundles.map(b => (b === client ? { ...b, enabled: true } : b))
            })
            return
          }
          if (!result?.ok || result.value.application !== 'applied') throw Error()
        }
        for (let n = 0; n < 100 && currentHost(); n++) {
          if (connectorsReady()) {
            close()
            openConnector(page)
            return
          }
          await new Promise(resolve => setTimeout(resolve, 90))
        }
        throw Error()
      } catch {
        if (currentHost()) report(tr('连接器状态未确认。请刷新工具并核对已安装组件的运行状态。'))
      } finally {
        if (currentHost()) setBusy(false)
      }
    }
    const command = (op, row) => () => load([{ op, id: row.id }])
    const group = t => {
      select(t)
      from('all')
      setFilter('')
      stage(new Map())
      say('')
      expand('')
      if (panel.current) panel.current.scrollTop = 0
    }
    const all = data?.rows ?? []
    const rows = all.filter(row => row.kind === tab)
    const builtin = (data?.workflows ?? []).map(row => ({
      ...row,
      id: row.name,
      source: 'AG_>',
      builtin: true,
      kind: 'skill'
    }))
    const inMenu = new Set(
      [...builtin, ...rows].filter(x => x.running || (x.builtin && x.active)).map(r => r.name)
    )
    const nativeRows = nativeSkills
      .filter(x => !inMenu.has(x.name))
      .map(x => ({
        ...x,
        id: 'native-' + x.name,
        kind: 'skill',
        source: 'DSH',
        native: true,
        active: true,
        invocation: { modelInvocable: x.modelInvocable, userInvocable: true }
      }))
    const entries =
      tab === 'skill'
        ? [...builtin, ...nativeRows, ...rows]
        : tab === 'mcp'
          ? [
              ...rows,
              ...(data?.managed ?? []).map(x => ({
                ...x,
                source: 'DSH',
                id: 'dsh-' + x.name,
                kind: 'mcp',
                native: true,
                active: true
              }))
            ]
          : []
    const q = filter.trim().toLowerCase().replace(/^[$/]/, '')
    const match = row =>
      !q || [row.name, row.description, row.source, row.endpoint].some(x => x?.toLowerCase().includes(q))
    const filtered = entries.filter(
      row =>
        match(row) &&
        (source === 'all' ||
          (source === 'on' ? row.active : source === 'off' ? !row.active : row.source === source.slice(1)))
    )
    const requests = tab === 'skill' ? skillRequests(entries, staged) : []
    const sets =
      tab === 'skill'
        ? [
            ['linked', tr('我的技能'), r => r.linked],
            ['sources', tr('在本机发现'), r => !r.linked && !r.builtin && !r.native],
            ['ag', tr('快捷工作流'), r => r.builtin],
            ['dsh', tr('当前会话的原生技能'), r => r.native]
          ]
        : [
            ['linked', tr('已链接的服务器'), r => r.linked],
            ['dsh', tr('由 DSH 管理'), r => r.native],
            ['sources', tr('在本机发现'), r => !r.linked && !r.native]
          ]
    function compact(name, title, action, extra = {}) {
      return (
        <button
          type="button"
          className="ag-icon-tool"
          aria-label={title}
          title={title}
          onClick={action}
          disabled={busy}
          {...extra}
        >
          <Icon name={name} />
        </button>
      )
    }
    function render(row) {
      const skill = row.kind === 'skill'
      const open = detail === row.id
      const trouble = row.problem || row.status === 'failed' || row.status === 'disconnected'
      const help = row.problem
        ? message(row.problem)
        : row.description ||
          row.endpoint +
            (row.parameters
              ? '  ·  ' + row.parameters + ' ' + (row.parameters === 1 ? tr('项参数') : tr('个参数'))
              : '')
      const origin = row.source
      const title =
        (skill && row.invocation?.userInvocable !== false && (row.native || row.builtin || row.running)
          ? '/'
          : '') + row.name
      const disabled = row.problem && row.problem !== 'changed'
      // Skills and quick workflows take one checkbox each; servers keep their own actions.
      const choice = skillChoice(row)
      const pending = !!choice?.op && staged.get(choice.key) === choice.op
      return (
        <li
          key={row.id}
          data-ag-item={row.name}
          data-ag-status={row.problem ?? row.status}
          data-ag-origin={origin}
          data-ag-linked={!!row.linked}
          data-ag-staged={pending || undefined}
          className="ag-tool-entry"
        >
          <div className="ag-tool-row">
            {choice ? (
              <input
                type="checkbox"
                disabled={busy || !choice.op}
                checked={skillChecked(row, staged)}
                aria-label={title}
                onChange={() => {
                  say('')
                  stage(current => toggleSkill(current, row))
                }}
              />
            ) : (
              <span className="ag-tool-symbol">
                <Icon name={skill ? 'memory' : row.endpoint?.startsWith('http') ? 'link' : 'terminal'} />
              </span>
            )}
            <div className="ag-tool-main">
              <div className="ag-tool-title">
                <strong title={title}>{title}</strong>
                {!row.builtin && <span title={origin}>{origin}</span>}
                {pending ? (
                  <small data-state="pending">{tr('待应用')}</small>
                ) : (
                  ((!skill && row.linked && !row.problem) || (row.native && !skill)) && (
                    <small data-state={row.status}>{message(row.status)}</small>
                  )
                )}
              </div>
              {!row.native || skill ? (
                <button
                  className="ag-tool-info"
                  data-trouble={!!trouble && row.problem !== 'disabled' && row.problem !== 'unsupported'}
                  title={help}
                  aria-expanded={open}
                  onClick={() => expand(open ? '' : row.id)}
                >
                  {help}
                </button>
              ) : null}
            </div>
            {!skill && (
              <div className="ag-tool-actions">
                {row.native ? (
                  <button disabled={unavailable || restart} onClick={() => connectors()}>
                    {tr('管理')}
                  </button>
                ) : (
                  <React.Fragment>
                    {row.running &&
                      compact('refresh', tr('重新连接'), command('restart', row), {
                        'data-ag-action': 'restart'
                      })}
                    {row.active && (!row.problem || row.problem !== 'changed') ? (
                      <button data-ag-action="disable" onClick={command('disable', row)} disabled={busy}>
                        {tr('停用')}
                      </button>
                    ) : !disabled ? (
                      <button data-ag-action="enable" onClick={command('enable', row)} disabled={busy}>
                        {row.problem === 'changed' ? tr('重新核对') : row.linked ? tr('启用') : tr('链接')}
                      </button>
                    ) : null}
                    {row.linked &&
                      compact('unlink', tr('解除链接'), command('unlink', row), {
                        'data-ag-action': 'unlink'
                      })}
                  </React.Fragment>
                )}
              </div>
            )}
          </div>
          {open && (
            <div className="ag-tool-expanded">
              <span>{title}</span>
              <p>{help}</p>
              {skill && (
                <p>
                  {row.invocation?.userInvocable === false
                    ? tr('仅模型可调用')
                    : row.invocation?.modelInvocable
                      ? tr('你和模型均可调用')
                      : tr('仅你可以调用')}
                </p>
              )}
              {row.problem && !skill && <p>{tr('请检查原配置，或在连接器中按支持的方式添加服务。')}</p>}
              {row.problem === 'changed' && row.endpoint && <p>{row.endpoint}</p>}
              {skill && row.linked && (
                <div className="ag-tool-controls">
                  <button data-ag-action="unlink" disabled={busy} onClick={command('unlink', row)}>
                    <Icon name="unlink" />
                    {tr('解除链接')}
                  </button>
                </div>
              )}
            </div>
          )}
        </li>
      )
    }
    const custom = data?.roots?.filter(root => root.kind === tab) ?? []
    const location = r => (
      <div key={r.id} className="ag-tool-location">
        <span>
          {r.label} · {r.count ? tr('已发现') + ' ' + r.count : tr('未找到兼容项')}
        </span>
        <button
          disabled={busy}
          title={tr('移除目录或文件后已链接的项目仍保留。')}
          onClick={command('removeRoot', r)}
        >
          {tr('停止发现')}
        </button>
      </div>
    )
    const changes = requests.reduce((n, request) => n + (request.ids?.length ?? 1), 0)
    const openConnectors = client?.enabled ? tr('管理连接器') : tr('启用并打开连接器')
    return (
      <div ref={panel} className="ag-settings ag-tools" aria-busy={busy}>
        <header className="ag-settings-title">
          <h2>{tr('工具')}</h2>
          {compact(
            'refresh',
            tr('刷新工具'),
            () => (tab === 'environment' ? reloadEnvironment(n => n + 1) : load()),
            { 'data-ag-refresh': true }
          )}
        </header>
        <div className="ag-tool-head">
          <div className="ag-tool-tabs" role="group" aria-label={tr('工具类别')}>
            {Object.entries({
              skill: tr('技能'),
              mcp: tr('MCP 服务器'),
              connector: tr('连接器'),
              visual: tr('图像'),
              environment: tr('环境')
            }).map(([id, name]) => (
              <button key={id} data-ag-tab={id} aria-pressed={id === tab} onClick={() => group(id)}>
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="ag-tool-intro">
          <p>
            {tab === 'skill'
              ? tr('输入 / 选择技能和命令。链接保留源目录，编辑后直接生效。')
              : tab === 'mcp'
                ? tr('从原配置连接。发现时不会启动服务，配置变更后需要重新核对。')
                : tab === 'visual'
                  ? tr('图片和图表可在本机预览。通过 AG 生成新图片时，每张单独确认并按分组计费。')
                  : tab === 'environment'
                    ? tr('本机工具默认只使用系统目录和常见开发工具路径。开启下列集成需在系统对话框中确认。')
                    : tr('通过原生插件管理应用、账户和权限。安装与登录由你确认。')}
          </p>
        </div>
        {(tab === 'mcp' || tab === 'connector') && (
          <div className="ag-service-choices">
            <section>
              <strong>{tr('远程 MCP')}</strong>
              <p>
                {tr(
                  '与官方插件分别管理。请先核对现有连接和服务地址。保存新连接后，打开其设置并选择连接以授权。'
                )}
              </p>
              <div>
                <button disabled={unavailable || restart} onClick={() => connectors(null, 'notion')}>
                  {client?.enabled ? tr('查看 Notion MCP') : tr('启用连接器并查看 Notion MCP')}
                </button>
                {names.includes('plaud') && (
                  <button disabled={unavailable || restart} onClick={() => connectors(null, 'plaud')}>
                    {client?.enabled
                      ? tr('查看 Plaud MCP（只读）')
                      : tr('启用连接器并查看 Plaud MCP（只读）')}
                  </button>
                )}
              </div>
              {!names.includes('plaud') && (
                <p>
                  {tr('要添加 Plaud（只读），请在插件页的连接器中添加服务器，地址为：')}{' '}
                  <code className="ag-server-address">{remoteServers.plaud}</code>
                </p>
              )}
              {['notion', 'plaud'].some(name =>
                data?.rows.some(r => r.kind === 'mcp' && r.name === name && r.running)
              ) && <p role="status">{tr('已有同名链接。请在 MCP 服务器页检查对应来源，无需再次添加。')}</p>}
              {!busy && (!manager || !client) && (
                <p role="status">{tr('连接器尚未就绪。请先完成启用或恢复已暂停的插件。')}</p>
              )}
            </section>
            <section>
              <p>
                {tr('搜索需要明确选择可用的搜索服务并保存。自动模式不会代选服务。打开已知网址可以单独使用。')}
              </p>
              <button
                disabled={!!data?.paused}
                onClick={() => {
                  if (openWebSearch()) close()
                  else report(tr('当前无法打开网页搜索设置。请先检查网页搜索与获取插件是否已启用。'))
                }}
              >
                {tr('打开网页搜索与获取')}
              </button>
            </section>
          </div>
        )}
        {error && tab !== 'environment' && <p role="alert">{error}</p>}
        {data?.paused && (tab === 'skill' || tab === 'mcp' || tab === 'connector') && (
          <p role="status" data-ag-paused>
            {tr(
              '插件已暂停，本次启动不运行已链接的技能和 MCP 服务器，也不经它们提供网页搜索。链接和核对结果都会保留，恢复插件后按原开关运行。'
            )}
          </p>
        )}
        {(restart || panelState === 'restartOff') &&
          !data?.paused &&
          (tab === 'connector' || tab === 'mcp') && (
            <p role="status">
              {restart
                ? tr('连接器启用设置已保存，请重启后再打开。')
                : tr('连接器停用设置已保存，重启后生效。')}
            </p>
          )}
        {tab === 'environment' ? (
          <HostEnvironment key={environment} />
        ) : tab === 'visual' ? (
          <VisualTools profile={profile} shortcuts={builtin} change={group} />
        ) : tab !== 'connector' ? (
          <React.Fragment>
            <div className="ag-tool-controls" data-for={tab}>
              <label>
                <Icon name="search" />
                <input
                  ref={search}
                  type="search"
                  autoComplete="off"
                  value={filter}
                  placeholder={tab === 'skill' ? tr('搜索技能') : tr('搜索')}
                  aria-label={tr('搜索工具')}
                  onChange={e => setFilter(e.target.value)}
                />
              </label>
              <select value={source} aria-label={tr('筛选工具')} onChange={e => from(e.target.value)}>
                <option value="all">{tr('全部')}</option>
                <option value="on">{tr('已启用')}</option>
                <option value="off">{tr('未启用')}</option>
                {[...new Set(entries.map(x => x.source).filter(Boolean))].map(name => (
                  <option key={name} value={'@' + name}>
                    {name}
                  </option>
                ))}
              </select>
              {tab === 'mcp' && (
                <React.Fragment>
                  <button
                    disabled={busy}
                    data-ag-add="mcp"
                    onClick={() => load([{ op: 'addRoot', kind: 'mcp' }])}
                  >
                    <Icon name="add" />
                    {tr('配置文件')}
                  </button>
                  <button
                    className="ag-primary"
                    disabled={unavailable || restart}
                    data-ag-open="mcp"
                    title={openConnectors}
                    onClick={() => connectors(null, 'new')}
                  >
                    <Icon name="external" />
                    {tr('添加服务器')}
                  </button>
                </React.Fragment>
              )}
            </div>
            {tab === 'mcp' && custom.map(location)}
            {tab === 'skill' && toolsError && (
              <p role="status">{tr('会话技能暂不可用，打开会话后可刷新。')}</p>
            )}
            {tab === 'skill' && changes > 0 && (
              <div className="ag-tool-selection" data-ag-staged-changes={changes}>
                <span role="status">
                  {tr('待应用的更改')} · {changes}
                </span>
                <button disabled={busy} data-ag-cancel onClick={() => stage(new Map())}>
                  {tr('取消')}
                </button>
                <button
                  className="ag-primary"
                  data-ag-apply
                  disabled={busy || tooManyLinks(requests)}
                  onClick={() => load(requests)}
                >
                  {tr('应用')}
                </button>
                {tooManyLinks(requests) ? (
                  <p role="alert">{tr('一次最多链接 256 项。')}</p>
                ) : (
                  requests.some(request => request.op === 'enable') && (
                    <p>{tr('链接或重新启用技能前，AG 会请你确认。')}</p>
                  )
                )}
              </div>
            )}
            {tab === 'skill' && notice && <p role="status">{notice}</p>}
            {!data && busy ? (
              <p role="status">{tr('正在查找工具…')}</p>
            ) : !filtered.length ? (
              <p className="ag-tool-empty">
                {q || source !== 'all'
                  ? tr('没有匹配的工具')
                  : tab === 'mcp'
                    ? tr('尚未发现服务器。选择 JSON 或 TOML 配置文件，或添加服务器。')
                    : tr('未找到兼容项')}
              </p>
            ) : null}
            {sets.map(([key, label, predicate]) => {
              const items = filtered.filter(predicate)
              if (!items.length) return null
              const short = key === 'sources' && tab === 'skill' && source === 'all' && !q && items.length > 5
              return (
                <section className="ag-tool-set" data-ag-set={key} key={key}>
                  <header>
                    <h3>
                      {label} <small>{items.length}</small>
                    </h3>
                  </header>
                  <ul>{(short && !unfolded ? items.slice(0, 4) : items).map(render)}</ul>
                  {short && (
                    <button
                      className="ag-tool-more"
                      onClick={() => showAll(!unfolded)}
                      aria-expanded={unfolded}
                    >
                      {unfolded ? tr('收起列表') : tr('查看全部') + ' (' + items.length + ')'}
                    </button>
                  )}
                </section>
              )
            })}
            {tab === 'skill' && (
              <section className="ag-tool-set" data-ag-set="folders">
                <header>
                  <h3>{tr('技能目录')}</h3>
                  <button
                    disabled={busy}
                    data-ag-add="skill"
                    onClick={() => load([{ op: 'addRoot', kind: 'skill' }])}
                  >
                    <Icon name="add" />
                    {tr('添加目录')}
                  </button>
                </header>
                <p>{tr('AG 在常用位置和你添加的目录中查找技能。添加目录不会启用其中的技能。')}</p>
                {custom.map(location)}
              </section>
            )}
          </React.Fragment>
        ) : (
          <section className="ag-tool-set" data-ag-set="apps">
            <header>
              <h3>{tr('应用连接')}</h3>
              <button
                className="ag-primary"
                disabled={unavailable || restart}
                data-ag-open="connector"
                onClick={() => connectors()}
              >
                <Icon name="external" />
                {openConnectors}
              </button>
            </header>
            <ul>
              {offerings().map(row => {
                const bundle = bundles?.find(b => b.name === row.packageName)
                const state = !bundles
                  ? 'unknown'
                  : !bundle?.installed
                    ? 'absent'
                    : data?.paused && bundle.enabled
                      ? 'held'
                      : status.state(row.packageName, bundle.enabled, bundle)
                return (
                  <li key={row.id} className="ag-tool-row">
                    <span className="ag-tool-symbol">
                      <Icon name={row.id} />
                    </span>
                    <div className="ag-tool-title">
                      <strong>{row.name}</strong>
                      <small data-state={state} role="status">
                        {connectorLabel(state) ?? message(state)}
                      </small>
                    </div>
                    {state === 'conflict' && (
                      <button disabled={unavailable || restart} onClick={() => group('mcp')}>
                        {tr('检查已有 MCP')}
                      </button>
                    )}
                    <button
                      disabled={unavailable || (restart && !bundle?.installed)}
                      onClick={() =>
                        connectors(bundle?.installed ? row.packageName : null, 'connector:' + row.id)
                      }
                    >
                      {bundle?.installed ? tr('管理') : tr('查看详情')}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
    )
  }
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      { name: 'settings.section', id: 'ag-tools', order: -8, label: () => tr('工具') },
      Tools
    )
  )
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: 'ag-tools' }, () => h(Icon, { name: 'tools' }))
  )
}
