// Additive customer trials. A fixture change is a named operation on the isolated
// peer. It is never a script, a URL, a launch request or a way to set the draft.
import assert from 'node:assert/strict'
import { crossSides } from '../../scripts/qa-cross-screens.mjs'

export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

const builtin = ['diagram', 'chart', 'image', 'brief', 'investigate', 'compare', 'check-work', 'handoff']
const skills = [...builtin, 'reframe', 'project-review']
const local = ['tools', 'skills', 'mcp', 'connectors', 'visuals']
const add = ['file', 'goal', 'plan', 'feedback']
const commands = ['compact', 'permission', 'model', 'export', 'ag', 'ag-auto']
const folder = '参考 资料/'
const report = '报告 乙.md'
const title = 'Studio review · 展览资料核对与图像说明 · A'
const longFile = 'Studio review 0123456789 · 展览资料核对与图像说明 · final bilingual reference.md'
const task = 'review 报告'
const methods = ['pointer', 'Tab', 'Enter']
const triggers = ['@', '$', '/']
const choices = ['model', 'permission']
const skill = name => ({ source: 'skill', ref: '/' + name, label: '$' + name, clipboardText: '$' + name })
const selected = name => ({ references: [skill(name)], menu: 'closed', focus: 'editor', claim: null })
const step = (op, value, expect = {}, events = []) => ({ op, value, expect, events })
const type = (value, expect) => step('type', value, expect)
const key = (value, expect, events) => step('key', value, expect, events)
const fixture = (value, expect, events) => step('fixture', value, expect, events)
const pick = (name, via, expect, source = 'command') => step('pick', { source, name, via }, expect)
const submit = (expect, ...events) => step('submit', 'Enter', expect, events)
const closed = { menu: 'closed', focus: 'editor' }
const clear = { ...closed, draft: '', references: [], claim: null, attachments: [] }
const untouched = { references: [], claim: null, panel: null }
const denial = reason => ['denials', reason]
const command = line => ['commands', line]
const prompt = name => ['prompts', '/' + name + ' ' + task]
const menu = name => ({ menu: 'trigger', includes: [name], focus: 'editor' })

export function composerMatrix(platform, arch, locale) {
  const side = Object.keys(crossSides).find(
    k => crossSides[k].platform === platform && crossSides[k].arch === arch
  )
  assert.ok(side && ['en', 'zh'].includes(locale), 'Unsupported composer route')
  const zh = locale === 'zh'
  const path = side === 'win' ? 'Z:/Demo Folder/' : '/Demo Folder/'
  const file = name => {
    const ref = '@"' + path + name + '"'
    return {
      source: 'reference',
      ref,
      label: name.split('/').at(-1) || name,
      clipboardText: ref,
      appearance: name.endsWith('/') ? 'folder' : 'file'
    }
  }
  const session = { account: 'A', workspace: 'A', session: 'A', connection: 1, binding: 1 }
  const catalog = {
    A: {
      files: [folder + '报告 甲.md', folder + report, 'abc.md', longFile],
      title,
      skills,
      excluded: ['unavailable', 'muted', 'private'],
      winner: 'installed',
      shadow: 'project',
      commands: [...add, ...commands],
      local
    },
    B: { files: ['B only.md'], title: 'B only · 独立会话', skills: ['other'] },
    models: ['claude-contract', 'gpt-contract'],
    accounts: ['A', 'B'],
    task,
    path,
    attachment: 'abc.md',
    external: false,
    billing: false,
    write: false
  }
  const trials = []
  const trial = (id, setup, ...steps) => {
    trials.push({
      id,
      index: trials.length,
      setup: { ...session, width: 1250, theme: 'light', ...setup },
      steps
    })
  }
  const references = [file(folder + report)]
  const hint = zh ? '/ 命令  ·  $ 技能  ·  @ 文件与会话' : '/ commands  ·  $ skills  ·  @ files & sessions'
  const sections = zh ? ['文件与文件夹', '对话'] : ['Files & folders', 'Sessions']
  const commandLabels = zh
    ? ['文件', '目标', '计划', '反馈', '压缩', '权限', '模型', '下载日志']
    : ['File', 'Goal', 'Plan', 'Feedback', 'Compact', 'Permission', 'Model', 'Export']
  const descriptions = zh
    ? [
        '管理技能、MCP 和连接器',
        '查找、链接或停用技能',
        '连接 MCP 服务器或检查状态',
        '管理应用与服务连接',
        '查看图表、读图和生图能力'
      ]
    : [
        'Manage skills, MCP servers and connectors',
        'Find, link or disable skills',
        'Link an MCP server or check its status',
        'Manage connected apps and services',
        'Check charts, vision and image generation'
      ]
  const slashRows = [...add, ...commands, ...local, ...skills]

  for (const chat of ['new', 'history'])
    for (const width of [1250, 670])
      for (const theme of ['light', 'dark'])
        trial(
          '01',
          { chat, width, theme },
          step('inspect', 'hint', { hint, readable: true, ...clear }),
          type('@', { ...menu(longFile), sections, fileOrder: true, readable: true }),
          key('Escape', { ...closed, draft: '@' }),
          key('Backspace', clear),
          type('$', { ...menu('project-review'), readable: true }),
          key('Escape', closed),
          key('Backspace', clear),
          type('/', { ...menu('ag-auto'), scrollable: true, readable: true }),
          key('ArrowUp', { active: 'last', inView: true })
        )

  trial(
    '02',
    {},
    type('@', { ...menu(folder), sections, fileOrder: true }),
    pick(folder, 'Enter', { ...closed, references: [file(folder)] }, 'reference')
  )
  for (const via of ['Tab', 'chevron'])
    trial(
      '02',
      {},
      type('@', menu(folder)),
      pick(folder, via, { ...menu(report), draft: '@"参考 资料/', crumb: true }, 'reference'),
      step('breadcrumb', 'root', { ...menu(folder), draft: '@"' })
    )
  trial(
    '02',
    {},
    type('@"参考 资料/报', { ...menu(report), rows: ['报告 甲.md', report] }),
    pick(report, 'Enter', { ...closed, references }, 'reference'),
    step('copy', 'reference', { clipboard: references[0].ref, references })
  )
  trial(
    '02',
    {},
    type('@', menu(title)),
    pick(title, 'pointer', { ...closed, sessionReference: title }, 'reference')
  )

  for (const literal of [
    'a+qa@example.test',
    '中文@例子.中国',
    'Z:\\Demo Folder\\abc.md',
    '/usr/bin',
    'https://example.invalid/a',
    '5/8'
  ])
    for (const op of ['type', 'paste'])
      trial('03', {}, step(op, literal, { ...closed, ...untouched, draft: literal, caret: literal.length }))
  trial('03', {}, type('/comp', menu('compact')), key('Escape', { ...closed, draft: '/comp', caret: 5 }))

  const mixed = '💡 核对 @ab 后文\n第二行'
  trial(
    '04',
    {},
    type('$brief', menu('brief')),
    pick('brief', 'Tab', selected('brief'), 'skill'),
    step('paste-file', mixed, { suffix: mixed, references: [skill('brief')], attachments: ['abc.md'] }, [
      ['intakes', 'abc.md']
    ]),
    step('caret', 'after-@ab', menu('abc.md')),
    pick(
      'abc.md',
      'Enter',
      {
        ...closed,
        suffix: ' 后文\n第二行',
        references: [skill('brief'), file('abc.md')],
        attachments: ['abc.md']
      },
      'reference'
    ),
    step('undo', 'once', { suffix: mixed, references: [skill('brief')], attachments: ['abc.md'] })
  )

  for (const name of skills)
    for (const via of methods)
      trial(
        '05',
        {},
        type('$', { ...menu(name), roster: skills, sections: [zh ? '技能' : 'Skills'] }),
        pick(name, via, selected(name), 'skill')
      )

  for (const prefix of ['$', '/'])
    trial(
      '06',
      { providers: 'duplicate' },
      type(prefix + 'refra', { ...menu('reframe'), rows: ['reframe'], winner: 'installed' }),
      pick('reframe', 'Enter', selected('reframe'), 'skill'),
      type(task, { ...selected('reframe'), suffix: task }),
      submit(clear, prompt('reframe'))
    )
  for (const [query, name] of [
    ['$复述意图', 'brief'],
    ['$restate', 'brief'],
    ['/核对工作', 'check-work'],
    ['/verify', 'check-work']
  ])
    trial('06', {}, type(query, menu(name)), key('Escape', { ...closed, draft: query }))

  for (const change of ['remove', 'plugin', 'preset', 'reconnect'])
    for (const prefix of ['$', '/'])
      for (const via of [...methods, 'Space'])
        for (const timing of ['before', 'after']) {
          const stale = { ...untouched, excludes: ['reframe', 'brief'] }
          const release = fixture('release-old-list', stale)
          trial(
            '07',
            { delay: 'replacement' },
            type(prefix + 'refra', menu('reframe')),
            fixture(change, stale),
            ...(timing === 'after' ? [release] : []),
            step('stale', via, stale),
            ...(timing === 'before' ? [release] : []),
            step('reset-editor', 'keys', clear),
            type(prefix, { ...menu('project-review'), excludes: ['reframe'] })
          )
        }
  const reselect = zh
    ? '技能列表已更改。请重新选择技能，核对草稿后再发送。'
    : 'The skill list changed. Select the skill again and review your draft before sending.'
  for (const change of ['remove', 'plugin', 'preset', 'reconnect', 'restart', 'remount', 'workspace']) {
    const retained = { references: [skill('reframe')], suffix: task, attachments: ['abc.md'], claim: null }
    trial(
      '07',
      { rich: true },
      type('$refra', menu('reframe')),
      pick('reframe', 'Enter', selected('reframe'), 'skill'),
      step('paste-file', task, retained, [['intakes', 'abc.md']]),
      fixture(change, retained),
      submit({ ...retained, notice: reselect }, denial('reselect-skill')),
      ...(change === 'remove' || change === 'workspace'
        ? []
        : [
            step('reset-editor', 'keys', clear),
            type('$refra', menu('reframe')),
            pick('reframe', 'Tab', selected('reframe'), 'skill'),
            type(task, { suffix: task }),
            submit(clear, prompt('reframe'))
          ])
    )
  }

  for (const name of ['goal', 'ag', 'compact', 'file', 'model', 'skills', 'reframe'])
    for (const order of ['skill-first', 'command-first'])
      for (const via of ['Enter', 'Space'])
        trial(
          '08',
          { collision: name, order },
          type('/' + name, {
            ...menu(name),
            owner: name === 'skills' ? 'ag-settings' : 'command',
            unique: name
          }),
          step('reset-editor', 'keys', clear),
          type('$' + name, menu(name)),
          pick(name, via, selected(name), 'skill'),
          type(task, { suffix: task }),
          submit(clear, prompt(name))
        )
  for (const when of ['open', 'picked'])
    trial(
      '08',
      { late: 'reframe' },
      type('$reframe', menu('reframe')),
      ...(when === 'open' ? [fixture('register-command', menu('reframe'))] : []),
      pick('reframe', 'Space', selected('reframe'), 'skill'),
      ...(when === 'picked' ? [fixture('register-command', selected('reframe'))] : []),
      type(task, { suffix: task }),
      submit(clear, prompt('reframe'))
    )
  trial(
    '08',
    {},
    type('/connectors', menu('connectors')),
    fixture('register-connectors'),
    step('stale', 'pointer', untouched)
  )

  for (const literal of ['$12', '$HOME', '$env:PATH', 'cost$', 'dir/$path'])
    trial('09', {}, type(literal, { ...closed, ...untouched, draft: literal, caret: literal.length }))
  trial(
    '09',
    {},
    type('$brief', menu('brief')),
    pick('brief', 'Tab', selected('brief'), 'skill'),
    type(' @ab', menu('abc.md')),
    pick('abc.md', 'Tab', { references: [skill('brief'), file('abc.md')] }, 'reference'),
    type(' $compare', menu('compare')),
    pick(
      'compare',
      'Enter',
      { ...closed, references: [skill('brief'), file('abc.md'), skill('compare')] },
      'skill'
    )
  )
  trial(
    '09',
    {},
    step('paste', '/brief ' + task, { ...untouched, draft: '/brief ' + task }),
    submit(clear, prompt('brief'))
  )

  trial(
    '10',
    {},
    type('/', {
      ...menu('ag'),
      sections: zh ? ['添加', '指令', '技能'] : ['Add', 'Commands', 'Skills'],
      commandLabels,
      descriptions,
      groups: ['command', 'ag-settings', 'skill'],
      roster: slashRows
    })
  )
  for (const [name, alias] of [
    ['goal', '目标'],
    ['plan', '计划'],
    ['permission', '权限']
  ])
    for (const token of [name, alias])
      trial('10', {}, type('/' + token, { ...menu(name), owner: 'command' }), key('Escape', closed))
  trial(
    '10',
    { preset: 'chat' },
    type('/', { ...menu('model'), excludes: ['goal'] }),
    type('goal', { ...untouched, excludes: ['goal'] })
  )

  for (const name of ['ag', 'ag-auto']) {
    const claim = { claim: name, menu: 'closed', focus: 'editor' }
    for (const via of methods)
      trial(
        '11',
        {},
        type('/' + name, menu(name)),
        pick(name, via, claim),
        step('delete-claim', 'keys', clear)
      )
    trial(
      '11',
      {},
      type('/' + name, menu(name)),
      pick(name, 'Enter', claim),
      type(task, { ...claim, suffix: task }),
      submit({ panel: name === 'ag' ? 'saved-graph' : 'confirm-routing' }, command('/' + name + ' ' + task)),
      step('cancel', 'panel', { panel: null })
    )
    for (const change of ['reconnect', 'remount', 'preset', 'refresh-commands'])
      trial(
        '11',
        {},
        type('/' + name, menu(name)),
        pick(name, 'Tab', claim),
        type(task, { ...claim, suffix: task }),
        fixture(change),
        submit(
          {
            suffix: task,
            savedClaim: name,
            notice: zh
              ? '会话或命令已更改。请重新选择并核对草稿。'
              : 'The session or command changed. Select the command again and review your draft.'
          },
          denial('reselect-command')
        )
      )
    for (const timing of ['pending', 'missing', 'rejected'])
      trial(
        '11',
        { prior: 'plain', lookup: timing },
        type('/' + name, menu(name)),
        pick(name, 'Enter', claim),
        type('next', { ...claim, suffix: 'next' }),
        fixture('remount-pending', { savedClaim: name }),
        fixture('earlier-receipt', { savedClaim: name, suffix: 'next', claim: null }),
        fixture('resolve-claim', { ...claim, savedClaim: name, suffix: 'next' })
      )
  }
  for (const name of ['compact', 'export'])
    for (const via of methods) {
      const line = '/' + name
      const choose = [type(line, menu(name)), pick(name, via, { ...closed, ...untouched, draft: line + ' ' })]
      trial('12', {}, ...choose, type('edit', { draft: line + ' edit' }), step('reset-editor', 'keys', clear))
      trial(
        '12',
        {},
        ...choose,
        submit(clear, command(line), ...(name === 'export' ? [['downloads', 'export']] : []))
      )
    }

  for (const name of ['file', 'feedback', ...local])
    trial(
      '13',
      {},
      type('/' + name, menu(name)),
      pick(name, 'Enter', { panel: name }, local.includes(name) ? 'ag-settings' : 'command'),
      step('cancel', 'panel', { ...closed, panel: null })
    )
  for (const name of choices) {
    const open = [
      type('/' + name, menu(name)),
      pick(name, 'Enter', {
        menu: name,
        focus: 'search',
        active: 'first',
        rows:
          name === 'model'
            ? catalog.models
            : zh
              ? ['每次询问', '工作区内修改', '完全权限', '自动审查']
              : ['Always ask', 'Workspace Write', 'Full access', 'Auto review']
      })
    ]
    for (const via of ['Escape', 'Shift+Tab'])
      trial(
        '13',
        {},
        ...open,
        key('ArrowDown', { active: 'second' }),
        key('ArrowUp', { active: 'first' }),
        type('zz-no-match', { rows: [], menu: name, focus: 'search' }),
        key('Enter', { rows: [], menu: name }),
        key(via, closed)
      )
    for (const via of ['Enter', 'Tab'])
      trial(
        '13',
        {},
        ...open,
        key('ArrowDown', { active: 'second' }),
        key(via, closed, [['choices', name === 'model' ? 'gpt-contract' : 'workspace-write']])
      )
    trial(
      '13',
      { delay: 'popup' },
      type('/' + name, menu(name)),
      pick(name, 'Tab', { menu: name, focus: 'search', pending: true }),
      key('Escape', closed),
      fixture('release-popup', closed)
    )
    for (const change of ['reconnect', 'remount'])
      trial(
        '13',
        {},
        ...open,
        fixture(change, { menu: 'closed' }),
        fixture('release-popup', { menu: 'closed' }),
        step('stale', 'pointer', untouched)
      )
  }
  for (const mode of ['full', 'auto'])
    trial(
      '13',
      {},
      type('/permission', menu('permission')),
      pick('permission', 'Enter', { menu: 'permission', focus: 'search' }),
      step('risk', mode, { panel: 'confirmation', confirmEnabled: false }),
      step('acknowledge', mode, { panel: 'confirmation', confirmEnabled: true }),
      step('cancel', 'panel', { panel: null })
    )

  // The pinned goal handler implements show by one bare command. Track the
  // boundary call, successful read and refusal separately, even with a file.
  const pause = zh
    ? '目标未更改。要暂停目标，请使用 /goal pause。'
    : 'Goal unchanged. Use /goal pause to pause it.'
  const unavailable = zh
    ? '此会话无法查询目标。请检查当前预设。'
    : 'Goal status is unavailable in this session. Check the current preset.'
  const states = ['empty', 'active', 'blocked', 'paused', 'complete']
  for (const word of ['status', 'stop'])
    for (const token of ['/goal', '/目标']) {
      const id = word === 'status' ? '14' : '15'
      for (const goal of [...states, 'unavailable'])
        for (const via of [
          'typed',
          'clipboard',
          'whitespace',
          'tab',
          'newline',
          'claim',
          'Space',
          'attachment'
        ]) {
          const claim = via === 'claim' || via === 'Space'
          if (claim && goal === 'unavailable') continue
          const attached = via === 'attachment'
          const draft = claim
            ? (zh ? '/目标 ' : '/goal ') + word
            : via === 'whitespace'
              ? '  ' + token + '  ' + word + '   '
              : token + (via === 'tab' ? '\t' : via === 'newline' ? '\n' : ' ') + word
          const keep = { draft, claim: claim ? 'goal' : null, attachments: attached ? ['abc.md'] : [], goal }
          const input = claim
            ? [
                type(token, menu('goal')),
                pick('goal', via === 'claim' ? 'Enter' : 'Space', { claim: 'goal' }),
                type(word, keep)
              ]
            : [
                step(
                  attached ? 'paste-file' : via === 'typed' ? 'type' : 'paste',
                  draft,
                  keep,
                  attached ? [['intakes', 'abc.md']] : []
                )
              ]
          const result =
            word === 'stop'
              ? submit({ ...keep, notice: pause }, denial('stop'))
              : goal === 'unavailable'
                ? submit({ ...keep, notice: unavailable }, denial('unavailable'))
                : attached
                  ? submit(
                      { ...keep, notice: 'Attachments only accompany a goal objective' },
                      command('/goal'),
                      ['attachmentOffers', 'abc.md'],
                      denial('attachment')
                    )
                  : submit({ ...clear, goal, shownGoal: goal }, command('/goal'), ['queries', goal])
          trial(id, { goal, via, handler: goal === 'unavailable' ? 'missing' : 'native' }, ...input, result)
        }
      for (const handler of ['no-source', 'no-controller', 'shadowed', 'missing']) {
        const draft = token + ' ' + word
        trial(
          id,
          { handler },
          step('paste', draft, { draft }),
          submit(
            { draft, notice: word === 'stop' ? pause : unavailable },
            denial(word === 'stop' ? 'stop' : 'unavailable')
          )
        )
      }
    }
  trial(
    '14',
    { goal: 'active' },
    step('paste', '/goal', { draft: '/goal' }),
    key('Escape', { draft: '/goal' }),
    submit({ ...clear, shownGoal: 'active', goal: 'active' }, command('/goal'), ['queries', 'active'])
  )

  for (const [args, goal, effect] of [
    ['status report', 'empty', 'create status report'],
    ['stop the redirection', 'empty', 'create stop the redirection'],
    ['edit status', 'active', 'edit status'],
    ['pause', 'active', 'pause'],
    ['resume', 'paused', 'resume'],
    ['clear', 'active', 'clear']
  ]) {
    const line = '/goal ' + args
    trial(
      '16',
      { goal },
      step('paste', line, { draft: line }),
      submit(clear, command(line), ['queries', goal], ['mutations', effect])
    )
  }
  for (const line of ['/plan off', '/plan message'])
    trial('16', { plan: true }, step('paste', line, { draft: line }), submit(clear, command(line)))

  for (const name of ['loop', 'swarm', 'arena', 'imagine', 'tasks', 'context', 'btw', 'reframe'])
    trial(
      '17',
      { providers: 'without-reframe' },
      type('/' + name, { ...untouched, excludes: [name], draft: '/' + name }),
      key('Escape', { ...closed, draft: '/' + name })
    )

  for (const prefix of triggers) {
    const open = type(prefix, { menu: 'trigger', focus: 'editor', active: 'first' })
    trial(
      '18',
      {},
      open,
      key('ArrowUp', { active: 'last', inView: true }),
      key('ArrowDown', { active: 'first', inView: true }),
      step('hover', 'second', { active: 'second', focus: 'editor' }),
      key('Escape', { ...closed, draft: prefix, caret: 1 }),
      key('Space', { draft: prefix + ' ', ...untouched }),
      key('Shift+Enter', { draft: prefix + ' \n' })
    )
    trial(
      '18',
      {},
      open,
      key('Shift+Tab', { ...closed, draft: prefix, caret: 1 }),
      step('reset-editor', 'keys', clear),
      open,
      step('outside', 'title', { menu: 'closed', draft: prefix })
    )
    const exact = { '@': '@ab', $: '$brief', '/': '/compact' }[prefix]
    trial(
      '18',
      {},
      type(exact, { menu: 'trigger' }),
      key('Escape', closed),
      key('Space', { ...untouched, draft: exact + ' ' })
    )
    for (const delay of ['initial', 'refinement'])
      trial(
        '18',
        { delay },
        ...(delay === 'initial'
          ? [type(prefix, { pending: true })]
          : [open, type(exact.slice(1), { pending: true })]),
        step('hold', 'Enter', { ...untouched, pending: true, draft: delay === 'initial' ? prefix : exact }),
        fixture('release-list', { menu: 'trigger', ...untouched }),
        key('Escape', closed)
      )
  }

  for (const target of [...triggers, ...choices])
    for (const stroke of [
      'Enter',
      'Space',
      'ArrowUp',
      'ArrowDown',
      'Tab',
      'Escape',
      'compositionend+Enter'
    ]) {
      const popup = choices.includes(target)
      const focus = popup ? 'search' : 'editor'
      const current = { menu: popup ? target : 'trigger', focus }
      trial(
        '19',
        { ime: 'zh' },
        ...(popup
          ? [type('/' + target, menu(target)), pick(target, 'Enter', current)]
          : [type(target, current)]),
        step('ime', stroke, { ...current, ...untouched, ime: stroke, unchangedSelection: true })
      )
    }

  for (const change of ['workspace', 'session', 'reconnect', 'replace-binding', 'account', 'logout'])
    for (const prefix of triggers) {
      const moved = ['workspace', 'session', 'account'].includes(change)
      const fresh = moved
        ? { '@': 'B only.md', $: 'other', '/': 'other' }[prefix]
        : { '@': 'abc.md', $: 'reframe', '/': 'reframe' }[prefix]
      const idle = { menu: 'closed', ...untouched }
      trial(
        '20',
        { delay: 'initial' },
        type(prefix, { pending: true }),
        fixture(change, idle),
        fixture('release-old-list', idle),
        ...(change === 'logout'
          ? []
          : [
              step('reset-editor', 'keys', clear),
              type(prefix, {
                ...menu(fresh),
                excludes: moved ? ['abc.md', title, 'reframe', 'project-review'] : ['B only.md', 'other']
              })
            ])
      )
    }
  for (const state of [
    'no-workspace',
    'inert',
    'blocked',
    'upload-pending',
    'read-only-account',
    'read-only-tools',
    'subagent'
  ])
    for (const prefix of triggers)
      trial(
        '20',
        { state },
        step('restricted-input', prefix, { ...untouched, blocked: state, excludes: ['B only.md', 'other'] })
      )

  assert.deepEqual(
    [...new Set(trials.map(t => t.id))].sort(),
    Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'))
  )
  return freeze({ platform, arch, locale, side, catalog, trials })
}
