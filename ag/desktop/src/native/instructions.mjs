import { tr, language, onLanguageChange } from '../i18n.ts'

// Settings → Global instructions. Rows carry metadata only: the text of a
// linked file is shown once, in the main process's native consent dialog.
// Layout reuses the tools grid. Pause and unlink are undoable, so they act
// at once; linking, enabling and reviewing a change always ask first.
const size = bytes => (bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KB')
const problems = () => ({
  missing: tr('找不到来源'),
  changed: tr('来源已更改，请重新核对'),
  unsupported: tr('无法读取：须为本机 UTF-8 文本文件'),
  limit: tr('超过 60 KB 上限'),
  secret: tr('疑似含有密钥，不能链接'),
  empty: tr('文件为空'),
  duplicate: tr('相同文字已在使用'),
  occupied: tr('AG 未接管账户文件'),
  held: tr('请求已暂停，请检查上方提示'),
  failed: tr('无法更新账户副本，请重试'),
  damaged: tr('AG 无法核对副本记录')
})
const hints = () => ({
  changed: tr('移动、替换或编辑文件后，需要再次核对才会使用。'),
  duplicate: tr('同一段文字只发送一次。请解除重复的链接，或从 AG 指令中删除这段文字。'),
  secret: tr('请先从文件中移除密钥，再刷新。'),
  limit: tr('请缩短文件，或停用其他全局指令后再试。'),
  occupied: tr(
    'AG 只会使用与已核对指令完全相同的文字，不会接管或删除这个文件。若要让 AG 更新副本，请先移出并保留此文件，再点刷新。'
  ),
  missing: tr('文件恢复到原位置且内容未变时会自动继续使用。'),
  damaged: tr(
    'AG 不会改动副本。请求未暂停时，仍会读取只含已核对文字的副本。仅当本账户的备份与两处副本都相符时，才可恢复 $DSH_HOME/state/ag-instructions.json。若不确定，请先移出并保留两处副本，再移出记录，然后点刷新。'
  )
})
const slotNotes = () => ({
  unsafe: tr(
    '：请求已暂停。请检查账户文件夹、agents 和 state 是否被重定向。若有链接，请恢复为本机普通文件夹或文件，不要修改链接目标。请保留无法读取或超过 60 KB 的文件，将它移出后点刷新。'
  ),
  stale: tr(
    '：AG 无法更新这份副本。在 AG 移除它之前，新的请求会暂停，以免 DSH 发送其中较早的文字，包括已停用或已解除链接的文件。请关闭正在使用此文件的程序或允许修改，然后点刷新。'
  ),
  unverified: tr(
    '：请求已暂停。此文件与当前核对过的指令不符。仅当本账户的备份与两处副本都相符时，才可恢复 $DSH_HOME/state/ag-instructions.json。若不确定，请先把两处现有的 AGENTS.md 分别移出到不同的备份文件夹，不要删除。再移出记录（如有），然后点刷新。'
  )
})

export function instructionView(data) {
  const rows = Array.isArray(data?.rows) ? data.rows : []
  const label = problems(),
    hint = hints()
  const item = row => {
    const actions = []
    if (!row.linked) {
      if (!row.problem) actions.push({ op: 'enableInstruction', label: tr('链接') })
    } else if (row.active && row.problem !== 'changed')
      actions.push({ op: 'disableInstruction', label: tr('停用') })
    else if (!row.problem || row.problem === 'changed')
      actions.push({
        op: 'enableInstruction',
        label: row.problem === 'changed' ? tr('重新核对') : tr('启用')
      })
    if (row.linked) actions.push({ op: 'unlinkInstruction', label: tr('解除链接'), icon: 'unlink' })
    const facts = [
      row.bytes !== undefined ? size(row.bytes) : '',
      row.lines !== undefined ? row.lines + tr(' 行', row.lines) : ''
    ]
      .filter(Boolean)
      .join('  ·  ')
    return {
      id: row.id,
      name: row.name,
      source: row.source,
      linked: !!row.linked,
      state: row.problem ?? row.status,
      // 'kept' means the loader can use approved text in a read-only copy.
      chip: !row.linked
        ? undefined
        : row.status === 'ready'
          ? { state: 'ready', text: tr('已启用') }
          : row.status === 'kept'
            ? { state: 'ready', text: tr('仍在使用') }
            : row.active
              ? { state: 'failed', text: tr('未生效') }
              : { state: 'paused', text: tr('已停用') },
      info: row.problem ? (label[row.problem] ?? tr('检查状态')) : facts,
      trouble: !!row.problem,
      details: [
        row.problem ? (hint[row.problem] ?? '') : '',
        tr('账户副本：') + row.destination,
        row.digest ? 'SHA-256 ' + row.digest : ''
      ].filter(Boolean),
      actions
    }
  }
  const note = slotNotes()
  const slots = Array.isArray(data?.slots) ? data.slots : []
  const folder = data?.folderHint
  const location = /^[a-f0-9]{10}$/.test(folder ?? '')
    ? tr(
        '请在应用数据目录（Windows 为 %APPDATA%，macOS 为 ~/Library/Application Support）中打开 AG Desktop/harness。审阅版请打开 AG Desktop Review/harness。此账户文件夹的名称开头是 '
      ) +
      folder +
      tr('。$DSH_HOME 指此文件夹，$DSH_AGENTS_HOME 指其中的 agents 文件夹。若无法唯一确认，请勿改动。')
    : ''
  const reuse = slots.some(s => s?.state === 'unverified')
    ? tr(
        '若要使用手写指令，请保留原件，将文字另存到未占用的 ~/.agents/AGENTS.md 或 ~/.dsh/AGENTS.md，再点刷新，选择「链接」并核对。'
      )
    : ''
  return {
    ready: data?.ready !== false,
    linked: rows.filter(row => row.linked).map(item),
    found: rows.filter(row => !row.linked).map(item),
    guidance: [location, reuse].filter(Boolean),
    notices: slots
      .filter(s => Object.hasOwn(note, s?.state))
      .map(s => ({ slot: s.slot, alert: true, text: s.destination + note[s.state] }))
  }
}

export function installInstructions(ctx, React, api, read, parts) {
  const { createElement: h, useState, useEffect, useRef, useSyncExternalStore } = React
  const { Icon } = parts
  function Instructions() {
    useSyncExternalStore(onLanguageChange, language)
    const [data, setData] = useState(null)
    const [busy, setBusy] = useState(true)
    const [error, report] = useState('')
    const [open, expand] = useState('')
    const current = useRef(0)
    async function load(action) {
      const revision = ++current.current
      setBusy(true)
      report('')
      try {
        const result = await read(api.tools(action ?? { op: 'instructions' }))
        if (current.current === revision) setData(result)
      } catch (e) {
        if (current.current !== revision) return
        report(e.message || tr('无法读取全局指令'))
        // The refreshed rows say why an action could not be completed.
        if (action) {
          const result = await read(api.tools({ op: 'instructions' })).catch(() => null)
          if (result && current.current === revision) setData(result)
        }
      } finally {
        if (current.current === revision) setBusy(false)
      }
    }
    useEffect(() => {
      void load()
      return () => {
        current.current++
      }
    }, [])
    const view = instructionView(data)
    const button = (item, action) => {
      const { op, icon: name, label } = action
      const icon = name && { className: 'ag-icon-tool', 'aria-label': label, title: label }
      return h(
        'button',
        {
          key: op,
          type: 'button',
          disabled: busy,
          'data-ag-action': op,
          ...icon,
          onClick: () => void load({ op, id: item.id })
        },
        icon ? h(Icon, { name }) : label
      )
    }
    const entry = item => {
      const opened = open === item.id
      return h(
        'li',
        {
          key: item.id,
          className: 'ag-tool-entry',
          'data-ag-item': item.name,
          'data-ag-status': item.state,
          'data-ag-linked': item.linked
        },
        h(
          'div',
          { className: 'ag-tool-row' },
          h('span', { className: 'ag-tool-symbol' }, h(Icon, { name: 'memory' })),
          h(
            'div',
            { className: 'ag-tool-main' },
            h(
              'div',
              { className: 'ag-tool-title' },
              h('strong', { title: item.name }, item.name),
              h('span', { title: item.source }, item.source),
              item.chip && h('small', { 'data-state': item.chip.state }, item.chip.text)
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'ag-tool-info',
                'data-trouble': item.trouble,
                'aria-expanded': opened,
                title: item.info,
                onClick: () => expand(opened ? '' : item.id)
              },
              item.info || tr('查看详情')
            )
          ),
          h('div', { className: 'ag-tool-actions' }, ...item.actions.map(action => button(item, action)))
        ),
        opened &&
          h(
            'div',
            { className: 'ag-tool-expanded' },
            h('span', null, item.name),
            ...item.details.map((text, i) => h('p', { key: i }, text))
          )
      )
    }
    const group = (key, title, items) =>
      items.length
        ? h(
            'section',
            { className: 'ag-tool-set', 'data-ag-set': key, key },
            h('header', null, h('h3', null, title, ' ', h('small', null, items.length))),
            h('ul', null, ...items.map(entry))
          )
        : null
    return h(
      'div',
      { className: 'ag-settings ag-tools ag-instructions', 'aria-busy': busy },
      h(
        'header',
        { className: 'ag-settings-title' },
        h('h2', null, tr('全局指令')),
        h(
          'button',
          {
            type: 'button',
            className: 'ag-icon-tool',
            'aria-label': tr('刷新'),
            title: tr('刷新'),
            disabled: busy,
            'data-ag-refresh': true,
            onClick: () => void load()
          },
          h(Icon, { name: 'refresh' })
        )
      ),
      h(
        'p',
        null,
        tr(
          '链接本机其他智能体使用的全局 AGENTS.md。AG 只把你核对过的版本复制到此账户，在项目指令之前按 DSH 原生顺序读取。'
        )
      ),
      error && h('p', { role: 'alert' }, error),
      ...view.notices.map(n =>
        h('p', { key: 'slot-' + n.slot, 'data-ag-slot': n.slot, role: 'alert' }, n.text)
      ),
      ...view.guidance.map((text, i) =>
        h('p', { key: 'guide-' + i, className: 'ag-instruction-note' }, text)
      ),
      !data && busy
        ? h('p', { role: 'status' }, tr('正在读取全局指令…'))
        : !view.ready
          ? h('p', { className: 'ag-tool-empty' }, tr('此窗口无法使用全局指令。请重新打开工作区后再试。'))
          : !view.linked.length && !view.found.length && data
            ? h(
                'p',
                { className: 'ag-tool-empty' },
                tr('未在本机找到全局指令文件。创建 ~/.agents/AGENTS.md 或 ~/.dsh/AGENTS.md 后点刷新。')
              )
            : null,
      group('linked', tr('已链接'), view.linked),
      group('sources', tr('在本机发现'), view.found),
      h(
        'section',
        { className: 'ag-tool-set', 'data-ag-set': 'order' },
        h('header', null, h('h3', null, tr('读取顺序'))),
        h(
          'ol',
          { className: 'ag-instruction-order' },
          ...[
            '~/.dsh/AGENTS.md',
            '~/.agents/AGENTS.md ' + tr('及其他客户端的全局文件'),
            tr('项目中的 AGENTS.md'),
            tr('AG 账户与对话指令')
          ].map((text, i) => h('li', { key: i }, text))
        ),
        h(
          'p',
          { className: 'ag-instruction-note' },
          tr('越往下越优先。这些文件不会覆盖你在对话中的直接要求。')
        )
      ),
      h(
        'p',
        { className: 'ag-instruction-note' },
        tr(
          '内容会随此账户的新对话发送给模型。已打开的对话在下一次请求时收到更改，但已发送的文字仍留在该对话中。AG 不会修改原文件，其他 AG 账户也不会使用这些链接。'
        )
      )
    )
  }
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      { name: 'settings.section', id: 'ag-instructions', order: -7, label: () => tr('全局指令') },
      Instructions
    )
  )
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: 'ag-instructions' }, () =>
      h(Icon, { name: 'memory' })
    )
  )
}
