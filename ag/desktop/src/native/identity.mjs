import { tr } from '../i18n.ts'
import { installLanguage } from './language.mjs'
import { account } from './account.jsx'
import { workbenchMounted } from './workbench-mounted.mjs'
import { installVisuals } from './visuals.jsx'
import { installUpdates } from './updates.jsx'
import { installTools } from './tools.jsx'
import { installInstructions } from './instructions.mjs'
import { composer } from './composer.jsx'
import { modelLabel } from './model-label.jsx'
import { modelsSection } from './models.jsx'
import { installPluginNotes } from './plugin-notes.jsx'
import { installStrikeMotion } from './strike-motion.mjs'
import { installTheme } from './theme.mjs'
import { windowRow } from './window-row.mjs'
import { installClosePreference } from './close-preference.jsx'

const read = async request => {
  const reply = await request
  if (reply?.error) throw Error(reply.error)
  return reply?.result
}

window.__ModuleLoader__.load({
  id: '@getag/dsh-ag-ui',
  factory: load => {
    const React = load('react')
    const primitives = load('@deepseek-ai/dsh-client-ui-primitives/client')
    const { Tooltip } = primitives
    const { createElement: h, useEffect, useRef } = React
    function Section() {
      const mark = useRef(null)
      useEffect(() => AGStudio.corner(mark.current, AG_SHADOW, true), [])
      return h('span', { className: 'ag-section', ref: mark, 'aria-hidden': true })
    }
    function Name() {
      const word = useRef(null)
      useEffect(() => AGStudio.corner(word.current, AG_SHADOW, false), [])
      return h('span', { className: 'ag-section-title', ref: word, 'aria-label': 'AG_>' }, 'AG_>')
    }
    function Hero() {
      const mark = useRef(null)
      useEffect(() => AGStudio.logo(mark.current, AG_SHADOW), [])
      return h(
        'span',
        { className: 'ag-hero', 'aria-label': 'AG_>' },
        h('span', { className: 'ag-copy' }, 'AG_>'),
        h('span', { ref: mark, 'aria-hidden': true })
      )
    }
    return {
      inject: ['slots', 'theme'],
      apply(ctx) {
        installTheme(ctx)
        ctx.effect(() => installStrikeMotion(document))
        windowRow(ctx, React, window.__AG_PRODUCT__)
        installClosePreference(ctx, React, window.__AG_PRODUCT__, primitives)
        const Credit = () => h('small', { className: 'ag-dsh-credit' }, tr('powered by DSH'))
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register({ name: 'conversation.composer.dock', id: 'ag-dsh-credit' }, () =>
            h('div', { className: 'ag-dsh-credit-row' }, h(Credit))
          )
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'ag-dsh-credit-fallback' }, () =>
            h('div', { className: 'ag-dsh-credit-fallback' }, h(Credit))
          )
        )
        ctx.slots.inject('sidebar.brand.mark', () =>
          ctx.slots.inject('sidebar.brand.name', function* () {
            yield ctx.slots.register({ name: 'sidebar.brand.mark' }, Section)
            yield ctx.slots.register({ name: 'sidebar.brand.name' }, Name)
          })
        )
        ctx.slots.inject('conversation.hero.brand.mark', () =>
          ctx.slots.register({ name: 'conversation.hero.brand.mark' }, Hero)
        )
        const api = window.__AG_PRODUCT__
        if (!api) return
        ctx.inject(['locale', 'configForms'], scope => {
          scope.effect(() => installLanguage(scope, api, read))
        })
        const mounted = workbenchMounted(api)
        ctx.effect(() => mounted.dispose)
        const parts = account(React, api, read, mounted.profile)
        installVisuals(ctx, React, parts, primitives)
        if (api.employee !== true) {
          installTools(ctx, React, api, read, parts)
          installInstructions(ctx, React, api, read, parts)
        }
        ctx.effect(() => parts.connect(ctx))
        ctx.slots.inject('conversation.input.model.label', () =>
          ctx.slots.register({ name: 'conversation.input.model.label' }, modelLabel(React, parts))
        )
        installPluginNotes(ctx, React, primitives)
        installUpdates(ctx, React, api, primitives)
        let forms
        if (api.employee !== true) {
          ctx.slots.inject('settings.launcher', () =>
            ctx.slots.register({ name: 'settings.launcher' }, parts.Launcher)
          )
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: 'ag-account',
                order: -10,
                label: () => tr('AG_> 账户')
              },
              parts.AccountSettings
            )
          )
          ctx.slots.inject('settings.section.icon', () =>
            ctx.slots.register({ name: 'settings.section.icon', id: 'ag-account' }, () =>
              h(parts.Icon, { name: 'user' })
            )
          )
          // Takes the native Models section that runtime/ag-ui/managed.mjs withdraws.
          const models = modelsSection(React, parts, () => forms)
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              { name: 'settings.section', id: 'models', order: 10, label: () => tr('分组模型') },
              models.ModelsSettings
            )
          )
        }
        ctx.inject(['configForms'], service => {
          forms = service.configForms
          service.effect(() => () => {
            forms = undefined
          })
        })
        ctx.inject(
          [
            'sessions',
            'conversation',
            'modelDirectories',
            'inputTriggers',
            'locale',
            'uiWorkspace',
            'uiSession',
            'connection',
            'remote',
            'remote.session'
          ],
          scope => {
            composer(React, api, read, parts, scope, Tooltip)
            mounted.services()
          }
        )
      }
    }
  },
  meta: () => ({ stylesheets: { 'ag.css': { text: () => AG_STYLE } } })
})
