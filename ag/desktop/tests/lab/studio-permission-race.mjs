// O4 in the hidden Electron lab: the guest keeps the group but loses only its
// image permission between the catalogue check and a confirmed request. The
// synthetic AG answers as C's broker does (backend/internal/desktop/http.go):
// 403 {"code":403,"message":"DESKTOP_GROUP_DENIED","reason":"DESKTOP_GROUP_DENIED"}.
// Only loopback fixtures; no account, paid call or provider is ever used.
import assert from 'node:assert/strict'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { reply, interaction } from './studio-media.mjs'

const variant = process.env.RACE14_VARIANT ?? 'work'
// image-invalidate14: 'input' runs both image-race14 patches alone, 'work'
// adds the follow-up (scoped withdrawal and the session permission notice).
const followup = process.env.INVALIDATE14_VARIANT ?? 'work'
const denied = '{"code":403,"message":"DESKTOP_GROUP_DENIED","reason":"DESKTOP_GROUP_DENIED"}'
const texts = {
  imageDenied: {
    zh: '此分组的 AG 生图权限当前不可用。请刷新分组，或在 AG 核对生图权限。',
    en: 'Image permission for this group is currently unavailable. Refresh the group or check image access on AG.'
  },
  noGroup: {
    zh: '此分组未获授权或已停用。请切换本次会话的分组，或在 AG 核对授权范围。',
    en: 'This group is unauthorised or disabled. Switch groups or check your access on AG.'
  },
  changed: {
    zh: '文件被移动、替换或修改。请在工作区中检查。',
    en: 'The file was moved, replaced or changed. Check your workspace.'
  },
  imageSession: {
    zh: '会话权限已更改（如只读或审批方式）。没有发送图片请求。',
    en: 'Session permissions changed (such as read-only or approval mode). No image request was sent.'
  }
}
const suffix = ' Do not retry or use another service.'
const state = { token: '', revoked: false, catalogues: 0, pictures: [] }

export async function fixture(_home, _folder, session) {
  session.image_group_ids = [session.group_id]
  state.token = session.access_token
}
// While the permission is off, AG's catalogue lists only chat models.
export async function serve(req, res) {
  if (req.url !== '/v1/models' || req.headers.authorization !== 'Bearer ' + state.token) return false
  state.catalogues++
  if (!state.revoked) return false
  res.end(
    JSON.stringify({
      data: [
        { id: 'claude-contract', input_modalities: ['text', 'image'] },
        { id: 'gpt-contract' },
        { id: 'deepseek-contract' }
      ]
    })
  )
  return true
}
async function payload(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks))
}
export async function pictures(req, res) {
  const body = await payload(req)
  state.pictures.push({
    model: body.model,
    n: body.n,
    size: body.size,
    format: body.response_format,
    sameGrant: req.headers.authorization === 'Bearer ' + state.token,
    revoked: state.revoked
  })
  res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }).end(denied)
}

const plain = content =>
  typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('')
export async function respond(req, res, steps) {
  const body = await payload(req)
  // Session titles and other tool-less helper calls.
  if (!body.tools?.length) return reply(res, body, 'Race fixture title')
  // DSH may add context after the typed text; the turn is the latest marker.
  const pattern = /\b(RaceImage-\d|ChatAfter-\d|ImageAgain-\d)\b/
  const latest = body.messages.findLast(m => m.role === 'user' && pattern.test(plain(m.content)))
  const marker = latest ? plain(latest.content).match(pattern)[1] : undefined
  const tool = body.tools?.find(t => t.function.name === 'ag_generate_image')
  const result = latest && body.messages.slice(body.messages.indexOf(latest) + 1).find(m => m.role === 'tool')
  steps.push({
    marker: marker ?? null,
    offered: !!tool,
    models: tool?.function.parameters?.properties?.model?.enum ?? null,
    toolResult: result ? plain(result.content) : null
  })
  if (!marker) return reply(res, body, 'Race fixture title')
  if (marker.startsWith('ChatAfter')) return reply(res, body, 'ChatStillWorks-' + marker.slice(-1))
  // After a tool result the model only reports; it never calls the tool again.
  if (result) return reply(res, body, 'RaceReply-' + marker.slice(-1) + ': no image was created.')
  if (!tool) return reply(res, body, 'ImageToolGone-' + marker.slice(-1))
  return reply(res, body, '', {
    id: 'race' + marker.slice(-1),
    name: 'ag_generate_image',
    args: { model: 'gpt-image-2', prompt: 'Race poster', size: '1024x1024' }
  })
}

export async function exercise(args) {
  const { app, tab, product, capture, output, graphSteps, folder, english } = args
  const { until, post } = interaction(args)
  const language = english ? 'en' : 'zh'
  const shot = async name => {
    await tab.waitForTimeout(450)
    await capture('race-' + name)
  }
  const shown = text => until('()=>document.body.innerText.includes(' + JSON.stringify(text) + ')', 200)
  const dialogs = () => app.evaluate(({ app }) => app.imageDialogs.length)
  async function confirmationOpen(count) {
    // DSH's own tool approval comes first; the AG confirmation follows it.
    for (let i = 0; i < 250; i++) {
      if ((await dialogs()) >= count) return
      await product(() =>
        [...document.querySelectorAll('button')]
          .find(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
          ?.click()
      )
      await tab.waitForTimeout(120)
    }
    throw Error('The AG image confirmation did not open')
  }
  const release = () =>
    app.evaluate(({ app }) => {
      app.holdImage = false
      app.releaseImage?.()
    })
  // Approve DSH's own tool step whenever it asks, until the turn has answered.
  async function settle(marker) {
    for (let i = 0; i < 300; i++) {
      if (await product(`()=>/(ImageToolGone|RaceReply)-${marker}\\b/.test(document.body.innerText)`)) return
      await product(() =>
        [...document.querySelectorAll('button')]
          .find(b => /^(Allow once|允许一次)$/i.test(b.innerText.trim()))
          ?.click()
      )
      await tab.waitForTimeout(120)
    }
    throw Error('Turn ' + marker + ' did not finish')
  }
  const group = await product(
    async () => (await window.__AG_PRODUCT__.profile()).result.groups.find(g => g.linked)?.groupId
  )
  const imageAccess = () =>
    product(
      `async()=>(await window.__AG_PRODUCT__.profile()).result.groups.find(g=>g.groupId===${group})?.generation??null`
    )
  const account = () =>
    tab.evaluate(async () => {
      const s = await window.ag.send({ type: 'state' })
      return { signedIn: !!s.account, issue: s.issue ?? null, revoking: !!s.revoking }
    })
  const last = marker => graphSteps.findLast(s => s.marker === marker && s.toolResult)
  // Open the finished turn and its tool step as a person would; return the
  // tool row DSH shows there (the same text the model received).
  async function openToolRow() {
    await product(() =>
      [...document.querySelectorAll('button,[role=button],summary')]
        .filter(e => /^(已完成|Completed)/.test(e.textContent.trim()))
        .at(-1)
        ?.click()
    )
    await tab.waitForTimeout(450)
    await product(() => {
      const leaf = [...document.querySelectorAll('*')].findLast(
        e => e.childElementCount <= 2 && /^(已调用工具|Called tools)$/.test(e.textContent.trim())
      )
      ;(leaf?.closest('button,[role=button],summary,[tabindex]') ?? leaf)?.click()
    })
    await tab.waitForTimeout(450)
    return product(
      () =>
        [...document.querySelectorAll('div')]
          .filter(e => e.childElementCount <= 4 && /^(工具调用|Tool call)/.test(e.textContent.trim()))
          .map(e => e.textContent.trim())
          .at(-1) ?? null
    )
  }
  const report = { variant, language, paid: false, transport: 'loopback synthetic AG', group, scenarios: {} }

  // 1. The race. The catalogue lists gpt-image-2; AG turns the permission off
  //    while the user reads the confirmation; the confirmed request goes once.
  assert.deepEqual(await imageAccess(), ['gpt-image-2', 'art-1'])
  await app.evaluate(({ app }) => {
    app.allowImage = true
    app.holdImage = true
  })
  await post('RaceImage-1 Please create the race poster.')
  await confirmationOpen(1)
  await shot('confirming')
  state.revoked = true
  await release()
  await shown('RaceReply-1')
  const raceRow = await openToolRow()
  await shot('denied')
  const race = last('RaceImage-1')
  const expected = (variant === 'base' ? texts.noGroup : texts.imageDenied)[language]
  const dialog = (await app.evaluate(({ app }) => app.imageDialogs))[0]
  report.scenarios.race = {
    toolRowShownToUser: raceRow,
    imageRequests: state.pictures.length,
    request: state.pictures[0],
    confirmations: 1,
    confirmation: {
      message: dialog.message,
      billingLine: dialog.detail.split('\n')[0],
      buttons: dialog.buttons,
      safeDefault: dialog.defaultId === 0 && dialog.cancelId === 0,
      prompt: dialog.detail.includes('Race poster'),
      model: dialog.detail.includes('gpt-image-2')
    },
    toolResultSeenByModel: race?.toolResult,
    expectedText: expected,
    scoped: race?.toolResult?.includes(texts.imageDenied[language]) ?? false,
    noGroupText: race?.toolResult?.includes(texts.noGroup[language]) ?? false,
    billingCaveat: race?.toolResult?.includes('may have been billed') ?? false,
    rawCode: race?.toolResult?.includes('DESKTOP_GROUP_DENIED') ?? false,
    filesWritten: (await readdir(folder)).filter(n => /^AG-.*\.png$/.test(n)).length
  }
  assert.equal(state.pictures.length, 1)
  assert.deepEqual(state.pictures[0], {
    model: 'gpt-image-2',
    n: 1,
    size: '1024x1024',
    format: 'b64_json',
    sameGrant: true,
    revoked: true
  })
  assert.ok(race?.toolResult?.includes(expected + suffix), 'Model read: ' + race?.toolResult)
  assert.ok(raceRow?.includes(expected), 'Tool row: ' + raceRow)
  assert.ok(!report.scenarios.race.billingCaveat && !report.scenarios.race.rawCode)
  assert.equal(report.scenarios.race.filesWritten, 0)
  assert.ok(report.scenarios.race.confirmation.safeDefault)

  // 2. Chat right after, on the same grant and group.
  await post('ChatAfter-2 Thanks. Just reply in text.')
  await shown('ChatStillWorks-2')
  await shot('chat-after')
  report.scenarios.chatAfter = {
    reply: 'ChatStillWorks-2',
    account: await account(),
    imageRequests: state.pictures.length
  }
  assert.deepEqual(report.scenarios.chatAfter.account, { signedIn: true, issue: null, revoking: false })

  // 3. The next turn with no refresh. After the follow-up the listing is
  //    already gone: no offer, no confirmation, no catalogue request. Before
  //    it, the stale listing was offered and a second paid confirmation
  //    opened (declined here, so nothing is sent).
  const withoutRefresh = await imageAccess()
  const before = state.catalogues
  await app.evaluate(({ app }) => {
    app.allowImage = false
    app.holdImage = false
  })
  await post('ImageAgain-3 Please create one more poster.')
  await settle('3')
  await shot('next-turn')
  report.scenarios.nextTurn = {
    imageAccessWithoutRefresh: withoutRefresh,
    toolOffered: graphSteps.findLast(s => s.marker === 'ImageAgain-3')?.offered ?? null,
    confirmations: await dialogs(),
    imageRequests: state.pictures.length,
    catalogueRequests: state.catalogues - before,
    account: await account()
  }
  if (followup === 'input') {
    assert.deepEqual(withoutRefresh, ['gpt-image-2', 'art-1'])
    assert.equal(report.scenarios.nextTurn.toolOffered, true)
    assert.equal(report.scenarios.nextTurn.confirmations, 2)
  } else {
    assert.deepEqual(withoutRefresh, [])
    assert.equal(report.scenarios.nextTurn.toolOffered, false)
    assert.equal(report.scenarios.nextTurn.confirmations, 1)
    assert.equal(report.scenarios.nextTurn.catalogueRequests, 0)
  }
  assert.equal(state.pictures.length, 1)
  assert.deepEqual(report.scenarios.nextTurn.account, { signedIn: true, issue: null, revoking: false })

  // Refresh the group, as the message says: AG's catalogue lists no image model.
  const reloads = state.catalogues
  await product(`async()=>{await window.__AG_PRODUCT__.connect(${group});return true}`)
  const refreshed = await imageAccess()
  report.scenarios.refresh = {
    catalogueReloaded: state.catalogues > reloads,
    imageAccessAfterRefresh: refreshed,
    imageRequests: state.pictures.length
  }
  assert.ok(report.scenarios.refresh.catalogueReloaded)
  assert.deepEqual(refreshed, [])
  assert.equal(state.pictures.length, 1)

  // 4. AG restores the permission; the session turns read-only while the
  //    confirmation is open. Nothing is sent and chat continues.
  state.revoked = false
  await product(`async()=>{await window.__AG_PRODUCT__.connect(${group});return true}`)
  assert.deepEqual(await imageAccess(), ['gpt-image-2', 'art-1'])
  const opened = await dialogs()
  await app.evaluate(({ app }) => {
    app.allowImage = true
    app.holdImage = true
  })
  await post('RaceImage-4 Please create the race poster.')
  await confirmationOpen(opened + 1)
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
  await shot('read-only-confirming')
  await release()
  await shown('RaceReply-4')
  const lockedRow = await openToolRow()
  await shot('read-only')
  const locked = last('RaceImage-4')
  await post('ChatAfter-5 Thanks. Just reply in text.')
  await shown('ChatStillWorks-5')
  await shot('read-only-chat-after')
  // Before the follow-up this said a file had moved.
  const notice = (followup === 'input' ? texts.changed : texts.imageSession)[language]
  report.scenarios.readOnlyAtApproval = {
    toolRowShownToUser: lockedRow,
    confirmations: await dialogs(),
    imageRequests: state.pictures.length,
    toolResultSeenByModel: locked?.toolResult,
    expectedText: notice,
    movedFileText: locked?.toolResult?.includes(texts.changed[language]) ?? false,
    chatAfter: 'ChatStillWorks-5',
    account: await account()
  }
  assert.equal(state.pictures.length, 1)
  assert.ok(locked?.toolResult?.includes(notice + suffix), 'Model read: ' + locked?.toolResult)
  assert.ok(lockedRow?.includes(notice), 'Tool row: ' + lockedRow)
  assert.deepEqual(report.scenarios.readOnlyAtApproval.account, {
    signedIn: true,
    issue: null,
    revoking: false
  })

  report.imageRequestsTotal = state.pictures.length
  report.modelSteps = graphSteps.filter(s => s.marker)
  await writeFile(
    join(output, (english ? 'en-' : '') + 'race-report.json'),
    JSON.stringify(report, null, 2) + '\n'
  )
}
