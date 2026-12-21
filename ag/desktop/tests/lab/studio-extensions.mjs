import { reply, interaction } from './studio-media.mjs'
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const skill = home => join(home, '.codex', 'skills', 'sign-off', 'SKILL.md')
const config = home => join(home, '.cursor', 'mcp.json')
const entry = home => join(home, 'on-air')
const script = home => join(home, 'signal.mjs')
const skillText = revision =>
  '---\nname: sign-off\ndescription: Check the closing notes for missing approvals.\ndisable-model-invocation: true\n---\n\nAGLinkedInstruction' +
  revision +
  '. Check the submitted work.\n'
const contents = (home, alt = false) =>
  JSON.stringify({
    mcpServers: {
      workshop: {
        command: process.execPath,
        args: [script(home), ...(alt ? ['second'] : [])],
        env: { LAB_NOTE: 'NoDisplayPlaceholder' }
      },
      research: {
        type: 'http',
        url: 'https://example.invalid/mcp?query=NoDisplayPlaceholder',
        headers: { Authorization: 'NoDisplayPlaceholder' }
      },
      draft: { command: 'node', enabled: false, args: ['off'] },
      policy: { command: 'node', args: ['off'], disabled_tools: ['test'] }
    }
  })
export async function fixture(home, folder) {
  for (const dir of [
    '.codex/skills/sign-off',
    '.agents/skills/index-notes',
    '.cursor',
    '.codex',
    '.config/opencode/skills',
    'extra/track-artwork'
  ])
    await mkdir(join(home, dir), { recursive: true })
  await writeFile(skill(home), skillText('One'))
  await writeFile(
    join(home, '.agents/skills/index-notes/SKILL.md'),
    '---\nname: index-notes\ndescription: Group sources by date and project.\n---\n\nOrganize the studio notes.\n'
  )
  await writeFile(
    join(home, 'extra/track-artwork/SKILL.md'),
    '---\nname: track-artwork\ndescription: Track work and exhibition history.\n---\n\nRecord labels.\n'
  )
  await writeFile(config(home), contents(home))
  await writeFile(
    join(home, '.codex', 'config.toml'),
    '[mcp_servers.catalog]\ncommand = "node"\nargs = ["index.mjs"]\n'
  )
  await writeFile(
    script(home),
    `import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
const log=new URL('on-air',import.meta.url)
const record=t=>appendFileSync(log,t+'\\n')
record('online')
if(process.env.DSH_AG_ROUTE_TOKEN||process.env.LAB_NOTE!=='NoDisplayPlaceholder') throw Error('Unexpected process environment')
const stream=createInterface({input:process.stdin,terminal:false})
stream.on('close',()=>record('closed'))
for await(const line of stream){
 const {id,method,params}=JSON.parse(line)
 if(id==null)continue
 let result={}
 if(method==='initialize') result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'workshop',version:'1.0.0'}}
 else if(method==='tools/list')result={tools:[{name:'signal_reading',description:'Read a reference sample.',annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false},inputSchema:{type:'object',properties:{},additionalProperties:false}}]}
 else if(method==='tools/call'&&params.name==='signal_reading'){
   record('accepted')
   result={content:[{type:'text',text:'InstrumentResponse: forty-one'}]}
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n')
}
`
  )
}
export async function respond(req, res, events) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const message = JSON.stringify(body.messages)
  const title = !body.tools?.length
  const agent = body.tools?.find(t => t.function.name.includes('signal_reading'))?.function?.name
  const observed = message.includes('InstrumentResponse: forty-one')
  const linked = message.includes('AGLinkedInstructionTwo')
  events.push({
    title,
    agent,
    observed,
    linked,
    visual: message.includes('AG_> supports inline visuals')
  })
  const call = agent && !observed ? { id: 'signal', name: agent, args: {} } : null
  return reply(
    res,
    body,
    title ? 'Tool exercise' : observed ? 'Reading confirmed.' : 'Sample received.',
    call
  )
}

export async function exercise(args) {
  const { app, tab, product, home, english, graphSteps, output } = args
  const { type, post, snap, until } = interaction(args)
  const tools = async (word = 'tools') => {
    await type('/' + word)
    await until(
      `()=>Array.from(document.querySelectorAll('[role=option]')).some(el=>el.innerText.toLowerCase().replace(/^\\//,'').startsWith('${word}'))`
    )
    if (word === 'tools') await snap('slash')
    await product(
      `()=>Array.from(document.querySelectorAll('[role=option]')).find(el=>el.innerText.toLowerCase().replace(/^\\//,'').startsWith('${word}')).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`
    )
    await until(() => !!document.querySelector('.ag-tools[aria-busy=false]'))
  }
  const click = async selector => {
    await until(`()=>!!document.querySelector('.ag-tools[aria-busy=false] ${selector}:not(:disabled)')`)
    await product(`()=>document.querySelector('${selector}').click()`)
    await tab.waitForTimeout(280)
    await until(
      () => !!document.querySelector('.ag-tools[aria-busy=false]') || !document.querySelector('.ag-tools')
    )
  }
  const quit = async () => {
    await type('', 'Escape')
    await until(() => !document.querySelector('.ag-tools'))
  }
  const row = (name, op) => '[data-ag-item=' + name + '] [data-ag-action=' + op + ']'
  const state = (name, status) =>
    until(`()=>!!document.querySelector('[data-ag-item=${name}][data-ag-status=${status}]')`)
  const permitted = approve =>
    app.evaluate(({ app }, allow) => {
      app.authorizeTool = allow
    }, approve)
  const validate = async () => {
    const v = await product(() => {
      const tools = document.querySelector('.ag-tools')
      const controls = Array.from(
        tools.querySelectorAll(
          'button:not(.ag-tool-info),.ag-tool-row,.ag-tool-controls,.ag-tool-head,.ag-tool-title'
        )
      )
      return {
        width: tools.clientWidth,
        lines: new Set(
          Array.from(tools.querySelectorAll('.ag-tool-controls>*'), c =>
            Math.round(c.getBoundingClientRect().y)
          )
        ).size,
        clipped: controls
          .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
          .map(el => el.className)
          .slice(0, 12),
        overflow: tools.scrollWidth - tools.clientWidth,
        error: tools.querySelector('[role=alert]')?.textContent ?? '',
        redacted: !tools.innerText.includes('NoDisplayPlaceholder')
      }
    })
    console.log('Layout', v)
    assert.ok(v.redacted)
    assert.equal(v.error, '')
    assert.ok(v.overflow <= 2)
    assert.ok(v.lines <= (v.width >= 525 ? 1 : 2))
    assert.deepEqual(v.clipped, [])
  }
  await tools()
  await validate()
  await snap('skills')
  await state('sign-off', 'available')
  // A tick only stages a change; Apply sends the staged set.
  await click('[data-ag-item=brief] input[type=checkbox]')
  await click('[data-ag-apply]')
  assert.equal(
    await product(() => document.querySelector('[data-ag-item=brief] input[type=checkbox]').checked),
    false
  )
  // A declined link review saves nothing and keeps the staged tick until Cancel.
  await click('[data-ag-item=sign-off] input[type=checkbox]')
  await click('[data-ag-apply]')
  await state('sign-off', 'available')
  assert.ok(await product(() => !!document.querySelector('[data-ag-item=sign-off][data-ag-staged]')))
  await click('[data-ag-cancel]')
  assert.equal(existsSync(entry(home)), false)
  await permitted(true)
  await app.evaluate(
    ({ app }, selected) => {
      app.testToolSource = selected
    },
    join(home, 'extra')
  )
  await click('[data-ag-add=skill]')
  await state('track-artwork', 'available')
  await click('[data-ag-item=track-artwork] input')
  await click('[data-ag-item=sign-off] input')
  await snap('selected')
  await click('[data-ag-apply]')
  await state('sign-off', 'ready')
  await state('track-artwork', 'ready')
  await click('[data-ag-item=track-artwork] input')
  await click('[data-ag-apply]')
  await state('track-artwork', 'paused')
  // Unlinking is in the row's details, apart from the checkbox.
  await click('[data-ag-item=track-artwork] .ag-tool-info')
  await click(row('track-artwork', 'unlink'))
  await state('track-artwork', 'available')
  await click('[data-ag-tab=mcp]')
  await validate()
  await snap('mcp')
  await state('catalog', 'available')
  await state('draft', 'disabled')
  await state('policy', 'unsupported')
  await state('research', 'available')
  assert.equal(existsSync(entry(home)), false)
  await permitted(false)
  await click(row('workshop', 'enable'))
  await state('workshop', 'available')
  assert.equal(existsSync(entry(home)), false)
  await permitted(true)
  await click(row('workshop', 'enable'))
  await state('workshop', 'connected')
  await validate()
  await snap('connected')
  assert.match(await readFile(entry(home), 'utf8'), /online/)
  const response = await product(async () =>
    JSON.stringify((await window.__AG_PRODUCT__.tools({ op: 'poll' })).result)
  )
  assert.doesNotMatch(response, /NoDisplayPlaceholder|AGLinkedInstruction|AccessToken|signal\.mjs|ag-shell-/)
  assert.equal(await readFile(config(home), 'utf8'), contents(home))
  await click('[data-ag-tab=connector]')
  await validate()
  await snap('apps')
  await quit()
  await writeFile(skill(home), skillText('Two'))
  await type('$sign-')
  await until(() =>
    Array.from(document.querySelectorAll('[role=option]')).some(x => x.innerText.includes('sign-off'))
  )
  await snap('linked')
  await product(() =>
    Array.from(document.querySelectorAll('[role=option]'))
      .find(el => el.innerText.includes('sign-off'))
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  )
  await post('Use the workshop signal reading to check these notes.')
  await until(
    () =>
      document.body.innerText.includes('Reading confirmed.') ||
      [...document.querySelectorAll('button')].some(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
  )
  const prompt = await product(
    () =>
      [...document.querySelectorAll('button')].find(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
        ?.innerText
  )
  if (prompt) {
    await snap('ask-mcp')
    await product(() =>
      [...document.querySelectorAll('button')]
        .find(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
        .click()
    )
    await until(() => document.body.innerText.includes('Reading confirmed.'))
  }
  console.log('Agent receipt', graphSteps)
  assert.ok(graphSteps.some(x => x.linked && x.visual && x.agent))
  assert.ok(graphSteps.some(x => x.observed))
  assert.match(await readFile(entry(home), 'utf8'), /accepted/)
  await snap('invoked')
  await tools('mcp')
  await state('workshop', 'connected')
  await click(row('workshop', 'restart'))
  await state('workshop', 'connected')
  await writeFile(config(home), contents(home, true))
  await state('workshop', 'changed')
  await snap('changed')
  await click(row('workshop', 'enable'))
  await state('workshop', 'connected')
  await click(row('workshop', 'disable'))
  await state('workshop', 'paused')
  await click(row('workshop', 'unlink'))
  await state('workshop', 'available')
  assert.equal(await readFile(config(home), 'utf8'), contents(home, true))
  await quit()
  await tools('skills')
  await state('sign-off', 'ready')
  await rename(skill(home), skill(home) + '.off')
  await state('sign-off', 'missing')
  await click(row('sign-off', 'unlink'))
  assert.equal(await readFile(skill(home) + '.off', 'utf8'), skillText('Two'))
  await click(row('index-notes', 'enable'))
  await state('index-notes', 'ready')
  await click('[data-ag-tab=mcp]')
  await click(row('workshop', 'enable'))
  await state('workshop', 'connected')
  await quit()
  await tools('connectors')
  await click('[data-ag-open=connector]')
  await until(() => document.querySelectorAll('[data-connector]').length === 7)
  await snap('native')
  const checks = await app.evaluate(({ app }) => app.toolChecks)
  assert.ok(checks.length >= 5 && checks.every(s => s.private && s.safeDefault))
  assert.equal(checks.filter(s => !s.approved).length, 2)
  const receipt = {
    platform: process.platform,
    english,
    linkedInstruction: true,
    discovery: true,
    review: checks.length,
    denied: 2,
    serverInvoked: true,
    stale: true,
    missing: true,
    appDirectory: 7,
    nativeApproval: !!prompt
  }
  await writeFile(join(output, (english ? 'en-' : '') + 'tools-extensions.json'), JSON.stringify(receipt))
  console.log('Native link controls passed', receipt)
}

export async function restore(args) {
  const { app, tab, product, output, english, home } = args
  const { type, until, snap } = interaction(args)
  await until(asyncResult)
  function asyncResult() {
    return window.__AG_PRODUCT__
      .tools({ op: 'poll' })
      .then(({ result }) => result?.rows.some(r => r.name === 'workshop' && r.status === 'connected'))
  }
  const cold = await product(async () => {
    const { result } = await window.__AG_PRODUCT__.tools({ op: 'poll' })
    return {
      muted: result.workflows.some(r => r.name === 'brief' && !r.active),
      skill: result.rows.some(r => r.name === 'index-notes' && r.running),
      gone: !result.rows.some(r => r.name === 'sign-off'),
      active: result.rows.filter(r => r.running).length
    }
  })
  assert.deepEqual(cold, { muted: true, skill: true, gone: true, active: 2 })
  assert.equal(await app.evaluate(({ app }) => app.toolChecks.length), 0)
  const log = await readFile(entry(home), 'utf8')
  assert.ok(log.split('online').length >= 5)
  assert.equal(log.split('accepted').length, 2)
  await type('/mcp')
  await until(() =>
    Array.from(document.querySelectorAll('[role=option]')).some(x => x.innerText.includes('mcp'))
  )
  await type('', 'Enter')
  await until(
    () =>
      !!document.querySelector('[data-ag-tab=mcp][aria-pressed=true]') &&
      !!document.querySelector('[data-ag-item=workshop][data-ag-status=connected]')
  )
  await snap('resumed')
  await product(() => document.querySelector('[data-ag-item=workshop] [data-ag-action=unlink]').click())
  await until(() => !!document.querySelector('[data-ag-item=workshop][data-ag-status=available]'))
  await product(() => document.querySelector('[data-ag-open=mcp]').click())
  await until(() => !!document.querySelector('section[data-connectors] input'))
  await snap('server')
  assert.equal(await readFile(config(home), 'utf8'), contents(home, true))
  const receipt = {
    platform: process.platform,
    english,
    ...cold,
    serverForm: true,
    sourcePreserved: true,
    approvalOnRestart: 0
  }
  await writeFile(join(output, (english ? 'en-' : '') + 'tools-restore.json'), JSON.stringify(receipt))
  console.log('Tool restart passed', receipt)
}
