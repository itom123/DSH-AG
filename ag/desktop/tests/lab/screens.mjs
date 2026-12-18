// Focused Electron probes use the same hidden WebContentsView and isolated
// account as electron-native. No native desktop capture or live model calls.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkCall } from '../../scripts/qa-customer.mjs'
import { graph } from './screen-graph.mjs'
import { status } from './screen-status.mjs'
import { branding } from './screen-branding.mjs'
import { appearance } from './screen-appearance.mjs'
import { indicators } from './screen-indicators.mjs'
import { approvals } from './screen-approvals.mjs'
import { models } from './screen-models.mjs'
import { mark } from './screen-mark.mjs'
import { lifecycle, automatic, disconnected } from './screen-lifecycle.mjs'

export function probeFor(name, customer = false) {
  const check = {
    lifecycle,
    automatic,
    disconnected,
    graph,
    status,
    branding,
    mark,
    models,
    approvals,
    appearance,
    indicators
  }[name]
  assert.ok(!customer || !check?.seed || (name === 'models' && check.select))
  assert.equal(typeof check, 'function')
  const calls = []
  return {
    catalog: check.catalog && (res => check.catalog(res, customer)),
    ...(customer && name === 'models' ? { select: check.select } : { seed: check.seed }),
    async respond(req, res) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      const frame = (delta, finish_reason = null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-test-' + calls.length,
          created: 12345,
          object: 'chat.completion.chunk',
          model: body.model,
          choices: [{ index: 0, delta, finish_reason }],
          ...(finish_reason && !title && check.usage ? { usage: check.usage(record) } : {})
        }) +
        '\n\n'
      const tag = [...JSON.stringify(body.messages).matchAll(/Screen-([A-Za-z0-9]+)/g)].at(-1)?.[1]
      const title = !body.tools?.length
      const record = {
        tag,
        title,
        model: body.model,
        ...(body.reasoning_effort && { effort: body.reasoning_effort }),
        foreground: JSON.stringify(body.messages).includes('ask_user_question in this foreground session'),
        afterTool: body.messages.at(-1)?.role === 'tool'
      }
      if (customer) checkCall(name, record)
      calls.push(record)
      const emit = content => res.write(frame({ content }))
      const end = (reason = 'stop') => res.end(frame({}, reason) + 'data: [DONE]\n\n')
      const tool = (name, input) => {
        res.write(
          frame({
            tool_calls: [
              {
                index: 0,
                id: 'call_test_' + calls.length,
                type: 'function',
                function: { name, arguments: JSON.stringify(input) }
              }
            ]
          })
        )
        end('tool_calls')
      }
      if (!title && tag === 'rejected') return res.writeHead(403).end('{}')
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(frame({ role: 'assistant', content: '' }))
      if (!title && check.reply?.({ body, record, res, emit, end, tool })) return
      emit(title ? 'Screen tests' : 'Received-' + tag)
      end()
    },
    async run(ctx) {
      const { product, capture, output } = ctx
      let app = ctx.app
      // A compatibility probe can close Electron and restart it on the same fixture.
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      const until = async (test, ms = 12000) => {
        const start = Date.now()
        do {
          if (await product(test)) return
          await wait(80)
        } while (Date.now() - start < ms)
        console.error(
          'Timed out',
          String(test).slice(0, 160),
          await product(() => document.body.innerText.slice(-300)),
          calls
        )
        throw Error('Expected native state did not arrive')
      }
      const snap = async label => {
        await wait(215)
        await capture('screen-' + label)
      }
      const input = async (text, events = []) =>
        app.evaluate(
          async ({ BrowserWindow }, { text, events }) => {
            const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
            if (text) await wc.insertText(text)
            for (const event of events) wc.sendInputEvent(event)
          },
          { text, events }
        )
      const press = (keyCode, modifiers = []) =>
        input(
          '',
          ['keyDown', 'keyUp'].map(type => ({ type, keyCode, modifiers }))
        )
      const click = async locate => {
        const point = await product(
          '() => {const el=(' +
            locate +
            ')(); if(!el) return null; const r=el.getBoundingClientRect(); const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2); return el.contains(el.getRootNode().elementFromPoint(x,y))?{x,y}:null}'
        )
        assert.ok(point, 'Missing or obscured: ' + String(locate).slice(0, 120))
        await input(
          '',
          ['mouseMove', 'mouseDown', 'mouseUp'].map(type => ({
            ...point,
            type,
            button: 'left',
            clickCount: 1
          }))
        )
        await wait(110)
      }
      const send = async (tag, command = '') => {
        await until(() => !!document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)'))
        await product(() =>
          document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)').focus()
        )
        await input(command + (tag ? 'Screen-' + tag : ''))
        await until(() => !!document.querySelector('button[aria-label="Send message"]:enabled'))
        await click(() => document.querySelector('button[aria-label="Send message"]:enabled'))
      }
      const resizeSidebar = async width => {
        const { x, y } = await product(() => {
          const r = document.querySelector('[data-side="sidebar"]').getBoundingClientRect()
          return { x: Math.floor(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        })
        await input('', [
          { type: 'mouseMove', x, y },
          { type: 'mouseDown', x, y, button: 'left', clickCount: 1 }
        ])
        await input('', [{ type: 'mouseMove', x: width, y, button: 'left', modifiers: ['leftButtonDown'] }])
        await wait(120)
        await input('', [{ type: 'mouseUp', x: width, y, button: 'left', clickCount: 1 }])
        await wait(280)
      }
      const theme = async name => {
        assert.ok(['light', 'dark'].includes(name))
        await product('()=>window.__AG_PRODUCT__.theme(' + JSON.stringify(name) + ')')
        await until('()=>document.body.hasAttribute("data-ds-dark-theme")===' + String(name === 'dark'))
        await wait(210)
      }
      const result = await check({
        ...ctx,
        restart: async duringLoading => {
          const next = await ctx.restart(duringLoading)
          app = next.app
          return next
        },
        calls,
        wait,
        until,
        snap,
        input,
        press,
        click,
        send,
        theme,
        resizeSidebar
      })
      const proof = await ctx.finish?.()
      const report = {
        platform: process.platform,
        arch: process.arch,
        name,
        calls,
        result,
        ...(proof && { customer: proof })
      }
      const suffix = ctx.frameScale ? '-' + Number(ctx.frameScale) * 100 : ''
      ctx.validate(report)
      // Freeze after the final owned close. The caller publishes once after
      // fixture teardown, under the original write observer and launch count.
      const receipt = JSON.stringify(report, null, 2) + '\n'
      return async () => {
        await writeFile(join(output, 'screen-' + name + suffix + '.json'), receipt, { flag: 'wx' })
        console.log('Checked', name, JSON.stringify(result).slice(0, 650))
      }
    }
  }
}
