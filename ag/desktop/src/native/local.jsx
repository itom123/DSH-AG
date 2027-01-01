import { tr } from '../i18n.ts'
const labels = () => ({
  t3: 'T3 Code',
  dsh: 'DeepSeek Harness',
  'dsh-db': 'DSH · SQLite',
  codex: 'Codex',
  'codex-old': tr('Codex · 已归档'),
  claude: 'Claude Code'
})
const when = n =>
  n
    ? new Date(n).toLocaleString(document.documentElement.lang || 'zh-CN', {
        dateStyle: 'medium',
        timeStyle: 'short'
      })
    : '—'
export function localRecords(React, api, read, Icon, sessions, open) {
  const { createElement: h, useEffect, useState, useRef } = React
  return function Local({ exit, close }) {
    const [sources, set] = useState(),
      [source, select] = useState(''),
      [list, show] = useState(),
      [preview, showPreview] = useState()
    const [busy, wait] = useState(false),
      [error, fail] = useState(''),
      [query, search] = useState(''),
      [max, more] = useState(60)
    const lock = useRef(false),
      live = useRef(false)
    async function run(task) {
      if (lock.current) return
      lock.current = true
      wait(true)
      fail('')
      try {
        await task()
      } catch (e) {
        if (live.current) fail(e.message)
      } finally {
        lock.current = false
        if (live.current) wait(false)
      }
    }
    useEffect(() => {
      live.current = true
      void run(async () => set(await read(api.localSources())))
      return () => {
        live.current = false
        void api.localClear().catch(() => {})
      }
    }, [])
    const choose = id =>
      run(async () => {
        select(id)
        show()
        showPreview()
        search('')
        more(60)
        show(await read(api.localSessions(id)))
      })
    const inspect = key =>
      run(async () => {
        const data = await read(api.localPreview(key))
        showPreview(data)
      })
    const commit = () =>
      run(async () => {
        const { session } = await read(api.localImport(preview.ticket))
        showPreview()
        await sessions.refresh()
        if (live.current) await open(session, close)
      })
    const rows =
      list?.items?.filter(
        entry =>
          !query.trim() ||
          (entry.name + ' ' + when(entry.at)).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
      ) ?? []
    const back = () => {
      fail('')
      if (preview) {
        showPreview()
        return
      }
      if (source) {
        select('')
        show()
        return
      }
      exit()
    }
    return (
      <section className="ag-local">
        <nav>
          <button type="button" disabled={busy} onClick={back}>
            <Icon name="back" />
            {preview ? tr('返回记录') : source ? tr('切换来源') : tr('会话与子任务')}
          </button>
          {source ? <strong>{labels()[source]}</strong> : null}
        </nav>
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">{tr('正在处理本地记录…')}</p>}
        {!source && sources && (
          <>
            <p>
              {tr(
                '已自动检查本机常用会话目录。选择来源后读取列表，点选一条记录预览。没有内容会在此时发送给模型。'
              )}
            </p>
            <div className="ag-origins">
              {Object.entries(labels()).map(([key, name]) => (
                <button
                  key={key}
                  type="button"
                  data-source={key}
                  disabled={busy || !sources.available.includes(key)}
                  onClick={() => choose(key)}
                >
                  <Icon name="history" />
                  <span>{name}</span>
                  <small>{sources.available.includes(key) ? tr('查看记录') : tr('未发现')}</small>
                </button>
              ))}
            </div>
            <p>{tr('导入范围仅限这台设备上的本用户记录。请先确认你有权使用这些内容。')}</p>
          </>
        )}
        {source && list && !preview && (
          <>
            <input
              type="search"
              placeholder={tr('按日期、标题或文件名查找')}
              aria-label={tr('筛选本机记录')}
              value={query}
              onChange={e => {
                search(e.target.value)
                more(60)
              }}
            />
            <div className="ag-local-files">
              {rows.slice(0, max).map(entry => (
                <button
                  key={entry.key}
                  type="button"
                  className="ag-local-entry"
                  title={entry.name}
                  disabled={busy}
                  onClick={() => inspect(entry.key)}
                >
                  <span>{entry.name}</span>
                  <small>
                    {when(entry.at)}
                    {entry.size ? ' · ' + Math.max(1, Math.round(entry.size / 1024)) + ' KB' : ''}
                  </small>
                </button>
              ))}
              {!rows.length && <p className="ag-empty">{tr('没有匹配的记录。')}</p>}
              {rows.length > max && (
                <button type="button" onClick={() => more(max + 60)}>
                  {tr('显示更多')}
                </button>
              )}
            </div>
            <footer>
              <span>
                {rows.length} {tr('条记录', rows.length)}
              </span>
              <button disabled={busy} type="button" onClick={() => choose(source)}>
                <Icon name="refresh" />
                {tr('重新扫描')}
              </button>
            </footer>
            {list.clipped && <p>{tr('仅列出可读取的近期记录。过大的压缩包和不可读的目录已跳过。')}</p>}
          </>
        )}
        {preview && (
          <>
            <div className="ag-local-target">
              <strong>{tr('导入到')}</strong>
              <span title={sources.workspace}>{sources.workspace}</span>
            </div>
            <p>
              {tr(
                '只复制以下对话文字，跳过工具、附件和原授权。新副本逐次询问权限。继续发送时，所选模型会收到对话历史。'
              )}
            </p>
            {preview.redacted && (
              <p className="ag-route-note">{tr('已遮盖部分疑似凭证。请自行复核其余敏感信息。')}</p>
            )}
            {preview.partial ? (
              <p className="ag-route-note">{tr('这是长会话的近期片段，较早的记录不会导入。')}</p>
            ) : (
              preview.omitted > 0 && (
                <p className="ag-route-note">
                  {tr('以下只包含最近的记录。前面有 {n} 条未纳入。').replace('{n}', String(preview.omitted))}
                </p>
              )
            )}
            <div className="ag-local-preview" tabIndex={0} aria-label={tr('本机记录预览')}>
              {preview.items.map((item, i) => (
                <article key={i}>
                  <h3>
                    {item.role === 'user' ? tr('你') : tr('助手')}
                    {item.time && <time>{when(item.time)}</time>}
                  </h3>
                  <div>{item.text}</div>
                </article>
              ))}
            </div>
            <footer>
              <span>
                {preview.items.length} {tr('条消息 · 不自动发送', preview.items.length)}
              </span>
              <button type="button" className="ag-apply" disabled={busy} onClick={commit}>
                {tr('导入并打开')}
              </button>
            </footer>
          </>
        )}
      </section>
    )
  }
}
