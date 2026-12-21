// Compile the real SFCs in memory and use Vue's renderer to exercise lifecycle,
// template handlers and focus transfers. No browser, Electron, sockets or disk writes.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'
import assert from 'node:assert/strict'
import type { Component } from 'vue'
import type { Action, DeviceStatus, Entry, QuotaSnapshot, SubmitSecret } from '../../src/ui/managed/view.ts'

const require = createRequire(import.meta.url)
const vue: typeof import('vue') = require('vue')
const sfc: typeof import('vue/compiler-sfc') = require('vue/compiler-sfc')
const ts: typeof import('typescript') = require('typescript')
const root = new URL('../../src/ui/managed/', import.meta.url)
const local = createRequire(new URL('view.ts', root))

function component(filename: string) {
  const source = readFileSync(new URL(filename, root), 'utf8')
  const { descriptor, errors } = sfc.parse(source, { filename })
  assert.deepEqual(errors, [])
  const script = sfc.compileScript(descriptor, { id: filename, inlineTemplate: true })
  const code = ts.transpileModule(script.content, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2023
    }
  }).outputText
  const exports = {} as { default: Component }
  compileFunction(code, ['exports', 'require'])(exports, (path: string) => {
    if (path === 'vue') return vue
    if (path === './ManagedEntry.vue') return component('ManagedEntry.vue')
    if (path === './copy.ts' || path === './view.ts') return local(path)
    throw Error('Unexpected renderer dependency')
  })
  return exports
}

const device = component('ManagedDevice.vue').default
type Doc = { activeElement: Element | null; body: Element | null }
class Element {
  tag: string
  text = ''
  value = ''
  ownerDocument: Doc
  parent: Element | null = null
  children: Element[] = []
  props: Record<string, unknown> = {}
  constructor(tag: string, document: Doc) {
    this.tag = tag
    this.ownerDocument = document
  }
  get content(): string {
    return [this.text, ...this.children.map(child => child.content)].join(' ').trim()
  }
  get descendants(): Element[] {
    return this.children.flatMap(child => [child, ...child.descendants])
  }
  contains(el: Element | null) {
    return this === el || (!!el && this.descendants.includes(el))
  }
  focus() {
    this.ownerDocument.activeElement = this
  }
  querySelector(selector: string) {
    return this.descendants.find(el =>
      selector.split(', ').some(part => {
        if (part === 'button:not(:disabled)') return el.tag === 'button' && !el.props.disabled
        if (part === '[data-replace]') return 'data-replace' in el.props
        if (part === '[data-cancel]') return 'data-cancel' in el.props
        if (part.startsWith('[data-ask=')) return el.props['data-ask'] === part.split('"')[1]
        return el.tag === part
      })
    )
  }
  fire(event: 'onClick' | 'onSubmit' | 'onKeydown' | 'onChange' | 'onInput', key = '') {
    const fn = this.props[event]
    assert.equal(typeof fn, 'function')
    let prevented = false
    if (typeof fn === 'function')
      fn({
        key,
        target: this,
        preventDefault() {
          prevented = true
        },
        stopPropagation() {}
      })
    return prevented
  }
}

export interface Input {
  status: DeviceStatus
  locale: 'zh' | 'en'
  now: number
  busy?: Action | Entry | null
  submitSecret?: SubmitSecret
  quota?: QuotaSnapshot
  canReplace?: boolean
  allowance?: import('../../src/ui/managed/view.ts').DeviceAllowance
  lockOnSleep?: boolean
}

export function mount(input: Input) {
  const doc: Doc = { activeElement: null, body: null }
  // Real DOM nodes are never proxied. Make the synthetic host equally opaque to Vue.
  const create = (tag: string) => vue.markRaw(new Element(tag, doc))
  const body = (doc.body = create('body'))
  const events: (Action | boolean)[] = []
  const props = vue.shallowReactive({
    submitSecret: () => {
      throw Error('Unexpected entry')
    },
    ...input,
    onAction: (a: Action) => events.push(a),
    onLockOnSleep: (enabled: boolean) => events.push(enabled)
  })
  function remove(el: Element) {
    if (!el.parent) return
    if (el.contains(doc.activeElement)) doc.activeElement = body
    el.parent.children.splice(el.parent.children.indexOf(el), 1)
    el.parent = null
  }
  const renderer = vue.createRenderer<Element, Element>({
    createElement: create,
    createText: text => Object.assign(create('text'), { text }),
    createComment: () => create('comment'),
    setText(el, text) {
      el.text = text
    },
    setElementText(el, text) {
      el.children = []
      el.text = text
    },
    patchProp(el, key, _old, value) {
      el.props[key] = value
    },
    insert(el, parent, anchor) {
      remove(el)
      el.parent = parent
      parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, el)
    },
    remove,
    parentNode: el => el.parent,
    nextSibling(el) {
      return el.parent?.children[el.parent.children.indexOf(el) + 1] ?? null
    }
  })
  const app = renderer.createApp({ render: () => vue.h(device, { ...props }) })
  app.mount(body)
  const all = (tag: string) => body.descendants.filter(el => el.tag === tag)
  const tick = async () => {
    await vue.nextTick()
    await vue.nextTick()
  }
  return {
    all,
    events,
    doc,
    tick,
    get text() {
      return body.content
    },
    get dom() {
      return body.content + JSON.stringify(body.descendants.map(el => el.props))
    },
    get fields() {
      return all('input').filter(el => el.props.type === 'password')
    },
    button(label: string) {
      const button = all('button').find(el => el.content === label)
      assert.ok(button, 'Expected action ' + label)
      return button
    },
    async update(changes: Partial<Input>) {
      Object.assign(props, changes)
      await tick()
    },
    async submit() {
      assert.ok(all('form')[0].fire('onSubmit'))
      await tick()
    },
    async escape() {
      assert.ok(all('section')[0].fire('onKeydown', 'Escape'))
      await tick()
    },
    unmount() {
      app.unmount()
    }
  }
}
