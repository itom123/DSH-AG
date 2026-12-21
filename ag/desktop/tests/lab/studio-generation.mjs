// An isolated protocol server checks image transport and permissions.
// No paid upstream call or real account is ever used by this fixture.
import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { reply, interaction } from './studio-media.mjs'

let picture
const calls = []
export async function fixture(_home, _folder, session) {
  session.image_group_ids = [session.group_id]
}
async function payload(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks))
}
export async function pictures(req, res) {
  const body = await payload(req)
  assert.deepEqual(body, {
    model: 'gpt-image-2',
    prompt: 'Workshop poster',
    size: '1024x1024',
    response_format: 'b64_json',
    n: 1
  })
  calls.push({ model: body.model, count: body.n })
  res.end(JSON.stringify({ data: [{ b64_json: picture }] }))
}

export async function respond(req, res, steps) {
  const body = await payload(req)
  if (!body.tools?.length) return reply(res, body, 'Poster study')
  const available = body.tools.some(t => t.function.name === 'ag_generate_image')
  const choices = body.tools.find(t => t.function.name === 'ag_generate_image')?.function.parameters
    ?.properties?.model?.enum
  const guidance = (choices?.includes('gpt-image-2') && choices?.includes('art-1')) || false
  // Native skill and policy messages may follow the actual slash command.
  const inputTurn = body.messages.slice(body.messages.findLastIndex(m => m.role === 'assistant') + 1)
  assert.ok(!JSON.stringify(body.messages).includes('User-authorized AG still image'))
  const latest = body.messages.findLast(m => m.role === 'user')
  const msg = JSON.stringify(latest.content)
  const visual =
    Array.isArray(latest.content) &&
    latest.content.some(
      m => m.type === 'image_url' && /^data:image\/(?:png|jpeg|webp);base64,/.test(m.image_url.url)
    )
  const last = body.messages.slice(body.messages.indexOf(latest) + 1).find(m => m.role === 'tool')
  const skill = JSON.stringify(body.messages).includes('For a new still picture use ag_generate_image')
  const accept = JSON.stringify(body.messages).includes('confirm a poster')
  const isVision = msg.includes('read the card')
  const result = typeof last?.content === 'string' ? last.content : last?.content?.map(m => m.text).join('\n')
  const file = result?.match(/!\[Generated image\]\(<(.+?)>\)/)?.[1]
  steps.push({
    available,
    readOnly: JSON.stringify(inputTurn).includes('Read-only poster check'),
    guidance,
    skill,
    accept,
    visual,
    isVision,
    tool: !!last,
    file: !!file,
    containsBytes: !!result?.includes('iVBOR'),
    cancelled: /取消|Cancel/.test(result)
  })
  console.log('Image exchange', steps.at(-1))
  if (isVision) return reply(res, body, visual ? 'Image payload received.' : 'No image input.')
  if (!available || !guidance) return reply(res, body, 'Image tool unavailable.')
  if (!last)
    return reply(res, body, '', {
      id: accept ? 'confirm' : 'decline',
      name: 'ag_generate_image',
      args: {
        model: accept ? 'art-1' : 'gpt-image-2',
        prompt: 'Workshop poster',
        size: accept ? '1536x1024' : '1024x1024'
      }
    })
  if (!file && !steps.at(-1).cancelled) console.log('Image tooling problem', result?.slice(-200))
  return reply(
    res,
    body,
    file ? 'Here is the poster.\n\n![Workshop](<' + file + '>)\n\nPoster delivered.' : 'No image was created.'
  )
}

export async function exercise(args) {
  const { app, tab, product, graphSteps, folder, output, english, requests } = args
  const { post, type, until, snap } = interaction(args)
  picture = await product(() => {
    const canvas = document.createElement('canvas')
    canvas.height = canvas.width = 1024
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f1ede0'
    ctx.fillRect(0, 0, 1024, 1024)
    ctx.fillStyle = '#151614'
    ctx.fillRect(56, 58, 916, 5)
    ctx.font = 'bold 36px monospace'
    ctx.fillText('AG_>     OPEN STUDIO', 56, 122)
    ctx.fillText('FORM  04', 789, 122)
    for (let i = 0; i < 12; i++) {
      ctx.save()
      ctx.translate(524, 473)
      ctx.rotate((i - 4) * 0.088)
      ctx.fillStyle = i % 4 === 0 ? '#eb621f' : '#116d66'
      ctx.fillRect(-401 + i * 68, -251, 49, 548)
      ctx.restore()
    }
    ctx.fillStyle = '#151614'
    ctx.font = 'bold 128px sans-serif'
    ctx.fillText('WORKSHOP', 46, 945)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await type('/visuals')
  await until(() =>
    [...document.querySelectorAll('[role=option]')].some(b => b.innerText.includes('visuals'))
  )
  await type('', 'Enter')
  await until(() =>
    document
      .querySelector('.ag-tools[aria-busy=false] [data-image-access=true]')
      ?.innerText.includes('gpt-image-2')
  )
  assert.match(
    await product(() => document.querySelector('[data-image-access]').innerText),
    /claude-contract/
  )
  await snap('images')
  await type('', 'Escape')
  await until(() => !document.querySelector('.ag-tools'))
  async function approval(completed) {
    await until(
      '()=>document.body.innerText.includes(' +
        JSON.stringify(completed) +
        ')||[...document.querySelectorAll("button")].some(b=>/^(Allow once|允许一次)$/i.test(b.innerText.trim()))'
    )
    await product(() =>
      [...document.querySelectorAll('button')]
        .find(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
        ?.click()
    )
    await until('()=>document.body.innerText.includes(' + JSON.stringify(completed) + ')')
  }
  await post('Please generate a poster and let me cancel it.')
  await approval('No image was created.')
  assert.equal(calls.length, 0)
  assert.ok(graphSteps.some(x => x.cancelled && x.tool))
  await snap('declined')
  await app.evaluate(({ app }) => {
    app.allowImage = true
  })
  const before = requests.filter(p => p === '/v1/usage').length
  // Pick DSH's actual built-in skill, keep the prompt unchanged while
  // choosing both options, then deliberately have the peer suggest others.
  await type('/imag')
  await until(() =>
    Array.from(document.querySelectorAll('[role=option]')).some(el =>
      /^\/?image\b/i.test(el.innerText.trim())
    )
  )
  await snap('image-command')
  await product(() =>
    Array.from(document.querySelectorAll('[role=option]'))
      .find(el => /^\/?image\b/i.test(el.innerText.trim()))
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  )
  await until(() => !!document.querySelector('.ag-picture-bar[data-ready=true] select'))
  await type('Please confirm a poster for the workshop.')
  const pick = async (index, value) => {
    await product(`()=>{
      const control=document.querySelectorAll('.ag-picture-bar select')[${index}]
      control.value='${value}'
      control.dispatchEvent(new Event('change',{bubbles:true}))
    }`)
    await until(
      `()=>document.querySelector('[role=textbox][contenteditable]').innerText.includes('${value}')`
    )
  }
  await pick(0, 'gpt-image-2')
  await pick(1, '1024x1024')
  const choice = await product(() => {
    const dock = document.querySelector('.ag-picture-bar')
    return {
      draft: document.querySelector('[role=textbox][contenteditable]').innerText,
      controls: Array.from(dock.querySelectorAll('select')).map(n => n.value),
      fits: dock.clientWidth >= dock.scrollWidth - 1,
      group: dock.querySelector('button').innerText
    }
  })
  assert.match(
    choice.draft,
    /^\/image --model=gpt-image-2 --size=1024x1024 Please confirm a poster for the workshop\./
  )
  assert.deepEqual(choice.controls, ['gpt-image-2', '1024x1024'])
  assert.match(choice.group, /Symphony|交响/)
  assert.ok(choice.fits)
  assert.equal(calls.length, 0)
  await snap('image-options')
  await post('')
  await approval('Poster delivered.')
  await until(() => document.querySelector('img[alt=Workshop]')?.naturalWidth === 1024)
  await tab.waitForTimeout(1250)
  assert.ok(requests.filter(p => p === '/v1/usage').length > before)
  assert.ok(graphSteps.some(x => x.accept && x.skill))
  const saved = (await readdir(folder)).filter(n => /^AG-[a-f0-9-]{36}\.png$/.test(n))
  assert.equal(saved.length, 1)
  assert.equal((await readFile(join(folder, saved[0]))).readUInt32BE(16), 1024)
  await snap('generated')
  const checks = await app.evaluate(({ app }) => app.toolChecks)
  assert.deepEqual(checks, [
    { valid: true, approved: false },
    { valid: true, approved: true }
  ])
  assert.equal(calls.length, 1)
  assert.ok(graphSteps.some(x => x.file) && !graphSteps.some(x => x.containsBytes))
  await product(async () => {
    const box = document.querySelector('[role=textbox][contenteditable]')
    box.focus()
    const canvas = document.createElement('canvas')
    canvas.width = 400
    canvas.height = 160
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#146859'
    ctx.fillRect(0, 0, 400, 160)
    ctx.fillStyle = 'white'
    ctx.font = 'bold 34px monospace'
    ctx.fillText('READING  42', 62, 86)
    const file = new File([await new Promise(ok => canvas.toBlob(ok))], 'card.png', { type: 'image/png' })
    const transfer = new DataTransfer()
    transfer.items.add(file)
    box.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer })
    )
  })
  await tab.waitForTimeout(700)
  await snap('vision-input')
  await post('Please read the card.')
  await until(() => document.body.innerText.includes('Image payload received.'))
  await snap('vision')
  assert.ok(graphSteps.some(x => x.visual))
  assert.equal(calls.length, 1)
  // Switch the actual DSH preset after the normal picture and vision paths.
  // An old tool definition or a retained system section must not survive it.
  await product(() =>
    [...document.querySelectorAll('button,button *')]
      .find(e => /^(Workspace Write|工作区内修改)$/.test(e.textContent.trim()))
      .click()
  )
  await until(() => /Read Only|只读|仅可查看/.test(document.body.innerText))
  await product(() =>
    [...document.querySelectorAll('button,span,div')]
      .filter(e => /^(Read Only|只读|仅可查看)$/.test(e.textContent.trim()))
      .at(-1)
      .click()
  )
  await until(
    () =>
      !document.body.innerText.includes('Workspace Write') &&
      !document.body.innerText.includes('工作区内修改')
  )
  await type('/image Read-only poster check.')
  await until(
    () =>
      !!document.querySelector('.ag-picture-bar[data-ready=false]') &&
      /Read-only session|只读会话/.test(document.querySelector('.ag-picture-bar').textContent)
  )
  await snap('image-locked')
  await post('')
  await until(() => document.body.innerText.includes('Image tool unavailable.'))
  const locked = graphSteps.at(-1)
  assert.ok(locked.readOnly && !locked.available && !locked.guidance && !locked.tool)
  assert.deepEqual(await app.evaluate(({ app }) => app.toolChecks), checks)
  assert.equal(calls.length, 1)
  assert.deepEqual(
    (await readdir(folder)).filter(n => /^AG-[a-f0-9-]{36}\.png$/.test(n)),
    saved
  )
  await writeFile(
    join(output, (english ? 'en-' : '') + 'tools-generation.json'),
    JSON.stringify(
      {
        platform: process.platform,
        english,
        transport: 'isolated AG protocol fixture',
        paid: false,
        usageRefreshed: true,
        selected: choice.controls,
        draftPreserved: true,
        dockFits: choice.fits,
        saved: saved.length,
        calls,
        checks,
        graphSteps
      },
      null,
      2
    ) + '\n'
  )
}
