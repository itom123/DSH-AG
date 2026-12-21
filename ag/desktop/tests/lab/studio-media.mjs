// The transport is synthetic. The staged DSH client resolves local Markdown
// with its own authenticated media service, image buttons and lightbox.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function reply(res, body, answer, call) {
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-tools',
      created: 3456,
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 1200, completion_tokens: 195, total_tokens: 1395 } } : {})
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (call)
    res.write(
      frame({
        tool_calls: [
          {
            id: 'call_' + call.id,
            index: 0,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) }
          }
        ]
      })
    )
  else res.write(frame({ content: answer }))
  res.write(frame({}, call ? 'tool_calls' : 'stop'))
  res.end('data: [DONE]\n\n')
}

export function interaction({ app, tab, product, capture }) {
  async function until(f, retries = 100) {
    for (let i = 0; i < retries; i++) {
      if (await product(f)) return
      await tab.waitForTimeout(120)
    }
    console.log('Failed UI step', String(f).slice(0, 175))
    await capture('tools-state')
    throw Error('Tools step timed out')
  }
  const type = async (text = '', key = '') => {
    await product(() => document.querySelector('[contenteditable="true"][role="textbox"]')?.focus())
    await app.evaluate(
      async ({ BrowserWindow }, { text, key }) => {
        const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
        if (text) await wc.insertText(text)
        if (key) for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: key })
      },
      { text, key }
    )
  }
  const post = async text => {
    if (text) await type(text)
    await until(
      () =>
        !!document.querySelector(
          'button[aria-label="Send message"]:enabled,button[aria-label="发送消息"]:enabled'
        )
    )
    await product(() =>
      document
        .querySelector('button[aria-label="Send message"]:enabled,button[aria-label="发送消息"]:enabled')
        .click()
    )
  }
  const snap = async name => {
    await tab.waitForTimeout(350)
    await capture('tools-' + name)
  }
  return { until, type, post, snap }
}

const target = folder => join(dirname(folder), 'Studio Report', 'charts')
export async function fixture(home, folder) {
  await mkdir(target(folder), { recursive: true })
  const skill = join(folder, '.agents', 'skills', 'signal-check')
  await mkdir(skill, { recursive: true })
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: signal-check\ndescription: Verify the lab readings and mark outliers.\ndisable-model-invocation: true\n---\n\nOnlyForTestingAGSkill. Inspect the given readings.\n'
  )
}
export async function respond(req, res, events, folder) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const title = !body.tools?.length
  const path = target(folder).replaceAll('\\', '/')
  const absolute = (process.platform === 'win32' ? '/' : '') + path
  const refs = [
    absolute + '/network.png',
    path + '/sources.png',
    encodeURI(absolute + '/sources.png'),
    './nested/关系 图.png',
    '../Studio Report/charts/network.png',
    pathToFileURL(join(target(folder), 'network.png')).href,
    absolute + '/late.png'
  ]
  events.push({
    title,
    gesture: JSON.stringify(body.messages).includes('OnlyForTestingAGSkill'),
    tools: body.tools?.length ?? 0
  })
  const visuals = refs.map((v, i) => '![Panel ' + (i + 1) + '](<' + v + '>)').join('\n\n')
  return reply(
    res,
    body,
    title ? 'Signal paths' : 'Six views of the same workshop.\n\n' + visuals + '\n\nEnd of study.'
  )
}

export async function exercise(args) {
  const { product, folder, graphSteps, output, english } = args
  const { type, until, post, snap } = interaction(args)
  const png = await product(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1160
    canvas.height = 226
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fafaf7'
    ctx.fillRect(0, 0, 1160, 226)
    ctx.fillStyle = '#202323'
    ctx.font = 'bold 24px monospace'
    ctx.fillText('SIGNAL PATH     /     06', 42, 54)
    ctx.strokeStyle = '#828480'
    ctx.lineWidth = 2
    ctx.strokeRect(42, 132, 1040, 1)
    const labels = ['Source 01', 'Sort + label', 'Archive', 'Review']
    for (let i = 0; i < 4; i++) {
      const x = 42 + i * 285
      ctx.fillStyle = ['#171a1a', '#127e70', '#3662a4', '#804785'][i]
      ctx.fillRect(x, 94, 214, 78)
      ctx.fillStyle = 'white'
      ctx.font = '23px monospace'
      ctx.fillText(labels[i], x + 20, 141)
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const img = Buffer.from(png, 'base64')
  await mkdir(join(folder, 'nested'), { recursive: true })
  for (const f of [
    join(target(folder), 'network.png'),
    join(target(folder), 'sources.png'),
    join(folder, 'nested', '关系 图.png')
  ])
    await writeFile(f, img)
  await type('$signal')
  await until(
    () =>
      document.querySelector('[role=option][data-source=skill]') ||
      Array.from(document.querySelectorAll('[role=option]')).some(x => x.innerText.includes('signal-check'))
  )
  await snap('dollar')
  await product(() =>
    Array.from(document.querySelectorAll('[role=option]'))
      .find(x => x.innerText.includes('signal-check'))
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  )
  await until(() =>
    document.querySelector('[role=textbox][contenteditable]')?.textContent.includes('signal-check')
  )
  await post('Show the signal path for each stage.')
  await until(() => document.body.innerText.includes('End of study.'))
  const status = () =>
    Array.from(document.querySelectorAll('img[alt^="Panel "]'), el => [el.alt, el.naturalWidth, el.complete])
  await until(() => document.querySelectorAll('img[alt^="Panel "],.ag-image-retry').length === 7)
  await product(() => {
    for (const el of document.querySelectorAll('img[alt^="Panel "]')) el.loading = 'eager'
  })
  await until(() => Array.from(document.querySelectorAll('img[alt^="Panel "]')).every(x => x.complete))
  console.log(
    'Image load',
    await product(status),
    'retry count',
    await product(() => document.querySelectorAll('.ag-image-retry').length)
  )
  assert.equal((await product(status)).filter(s => s[1] === 1160).length, 6)
  assert.equal(await product(() => document.querySelectorAll('.ag-image-retry').length), 1)
  await snap('retry')
  await writeFile(join(target(folder), 'late.png'), img)
  await product(() => document.querySelector('.ag-image-retry').click())
  await until(() => document.querySelector('img[alt="Panel 7"]')?.naturalWidth === 1160)
  await snap('inline')
  await product(() => document.querySelector('img[alt="Panel 7"]').closest('button').click())
  await until(() => !!document.querySelector('[role=dialog] img, dialog[open] img'))
  await snap('zoom')
  await type('', 'Escape')
  assert.ok(graphSteps.some(x => !x.title && x.gesture))
  const receipt = {
    platform: process.platform,
    english,
    gesture: true,
    local: 6,
    recovered: 1,
    lightbox: true
  }
  await writeFile(join(output, (english ? 'en-' : '') + 'tools-media.json'), JSON.stringify(receipt))
  console.log('Image and skill regression passed', receipt)
}
