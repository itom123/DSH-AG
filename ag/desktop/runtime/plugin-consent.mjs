// Two optional DSH bundles act beyond the conversation once switched on.
// Session auto-resume lists the conversations a quit interrupted, and each
// one the person continues is a new paid turn; reasoning translation sends
// expanded reasoning to Bing or Google. The Plugins page and recommendation
// cards switch them on only after the notice in scripts/plugin-state.mjs.
// The pinned plugin_manager tool makes the same profile change for every
// agent, subagent, diagram step and program, and full access approves
// nothing per call. Refuse those opt-ins with DSH's own policy seams: in
// `tools/pre-execute`, before any approval is shown, and as a tool guard,
// which no later policy listener can turn back into permission. Switching
// off, listing, removal and every other plugin keep the native flow.

import { posix } from 'node:path'

export const name = 'ag-plugin-consent'
export const inject = ['tools']

// Each bundle with the modules its pinned patch declares (tests compare them).
export const consentBundles = {
  '@deepseek-ai/dsh-session-auto-resume': {
    modules: ['@deepseek-ai/dsh-session-auto-resume'],
    title: { en: 'Session auto-resume', zh: '会话续跑' },
    effect: {
      en: 'Turning it on lets AG_> list the conversations a quit interrupted at the next launch; each one the person then chooses to continue makes new model requests, which may be charged',
      zh: '开启后，AG_> 会在下次启动时列出因退出而中断的会话；用户每选择继续一个会话，都会产生新的模型请求，可能计费'
    }
  },
  '@deepseek-ai/dsh-experimental-cot-translation-bundle': {
    modules: [
      '@deepseek-ai/dsh-experimental-translator',
      '@deepseek-ai/dsh-experimental-client-ui-cot-translation'
    ],
    title: { en: 'Machine translation of reasoning', zh: '思考过程机器翻译' },
    effect: {
      en: 'Turning it on sends expanded reasoning to a third-party translation service, Microsoft Bing by default',
      zh: '开启后，展开的思考内容会发送到第三方翻译服务，默认是微软 Bing'
    }
  }
}
const owners = new Map(
  Object.entries(consentBundles).flatMap(([bundle, { modules }]) => modules.map(module => [module, bundle]))
)
// The manager finds a bundle as a directory below node_modules. On Windows
// it also accepts another case, backslashes, and empty or dot segments.
function consentOf(target) {
  if (typeof target !== 'string') return undefined
  const key = posix.normalize(target.trim().toLowerCase().replaceAll('\\', '/')).replace(/\/+$/, '')
  return Object.hasOwn(consentBundles, key) ? key : undefined
}

// The packages a plain registry spec installs, its npm alias target
// included. Paths, tarballs, Git sources and protocol or shorthand ranges
// name their package only once installed: undefined.
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const RANGE = /^[\w.^~<>=|*+\- ]+$/
export function registryPackages(spec) {
  if (typeof spec !== 'string') return undefined
  const names = []
  let rest = spec.trim()
  for (;;) {
    const at = rest.indexOf('@', 1)
    const name = at === -1 ? rest : rest.slice(0, at)
    if (!PACKAGE.test(name)) return undefined
    names.push(name)
    if (at === -1) return names
    const range = rest.slice(at + 1)
    if (names.length === 1 && range.startsWith('npm:')) rest = range.slice(4)
    else return RANGE.test(range) ? names : undefined
  }
}

function managesPlugins(exec) {
  for (let tool = exec?.definition; tool; tool = tool.origin) if (tool.name === 'plugin_manager') return true
  return exec?.name === 'plugin_manager'
}

/**
 * The opt-in a plugin_manager call asks for: `{ bundle }` switches on a
 * consent bundle, `{ source: true }` installs and switches on a package named
 * only by its files. Anything but literal `enabled: false` counts as on; the
 * tool validates its own arguments later.
 * @param exec - the pending tool execution.
 * @param entryOf - loader entry for a plugin entry id: `{ name, enabled }`.
 */
export function optIn(exec, entryOf = () => undefined) {
  if (!managesPlugins(exec)) return undefined
  const args = exec.arguments
  if (args === null || typeof args !== 'object' || args.enabled === false) return undefined
  const { action, target } = args
  if (typeof target !== 'string') return undefined
  if (action === 'set_bundle') {
    const bundle = consentOf(target)
    return bundle && { bundle }
  }
  if (action === 'set_plugin') {
    const entry = entryOf(target)
    const bundle = owners.get(entry?.name)
    return bundle && { bundle, enabled: entry.enabled }
  }
  if (action !== 'install_bundle') return undefined
  const names = registryPackages(target)
  if (names === undefined) return { source: true }
  const bundle = names.map(consentOf).find(Boolean)
  return bundle && { bundle }
}

// Follows the live AG language, like the speech provider.
const english = () => process.env.DSH_AG_UI_LANG === 'en'
const info = code => ({ name: 'AgPluginConsentError', code })
export function denial({ bundle, enabled, source }) {
  if (source)
    return {
      reason: english()
        ? 'Plugin not installed: from a Git repository, tarball or local directory, AG_> installs plugins switched off. Call install_bundle again with enabled false, then switch it on with set_bundle.'
        : '未安装插件：从 Git 仓库、压缩包或本地目录安装时，AG_> 只会先保持关闭。请以 enabled 为 false 重新调用 install_bundle，再用 set_bundle 开启。',
      info: info('AG_PLUGIN_INSTALL_SWITCHED_OFF')
    }
  const { title, effect } = consentBundles[bundle]
  return {
    reason: english()
      ? 'Plugin unchanged: ' +
        title.en +
        (enabled === undefined ? '' : enabled ? ' is on' : ' is off') +
        '. ' +
        effect.en +
        '. Only the person using AG_> can turn it on, in Plugins → More → ' +
        title.en +
        ', after confirming the notice there. Tell them how; do not retry or change profile files to work around this.'
      : '未更改插件：「' +
        title.zh +
        '」' +
        (enabled === undefined ? '' : enabled ? '目前已开启' : '目前未开启') +
        '。' +
        effect.zh +
        '。只有使用 AG_> 的人可以开启：在左栏「插件 → 更多 → ' +
        title.zh +
        '」中确认说明后开启。请告诉对方如何操作，不要重试，也不要改动配置文件绕过。',
    info: info('AG_PLUGIN_CONSENT_REQUIRED')
  }
}

export function apply(ctx) {
  const entryOf = id => {
    const loader = ctx.get('loader')
    if (loader === undefined) return undefined
    for (const entry of loader.entries())
      if (entry.id === id) return { name: entry.options?.name, enabled: !entry.disabled }
    return undefined
  }
  // Read the listing the manager offers: the real state for the message, and
  // the rows of a bundle installed under another name.
  const listed = async name => {
    try {
      return (await ctx.get('pluginManager')?.listBundles({ names: [name] }))?.[0]
    } catch {
      return undefined
    }
  }
  ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      if (!managesPlugins(exec)) return next()
      let found = optIn(exec, entryOf)
      const { action, target } = exec.arguments ?? {}
      if (found?.bundle && action !== 'set_plugin') found.enabled = (await listed(found.bundle))?.enabled
      else if (found === undefined && action === 'set_bundle' && exec.arguments.enabled !== false) {
        const other = await listed(target)
        const bundle = other?.rows?.map(row => owners.get(row.moduleName)).find(Boolean)
        if (bundle) found = { bundle, enabled: other.enabled }
      }
      return found ? { kind: 'deny', ...denial(found) } : next()
    },
    { global: true, prepend: true }
  )
  ctx.tools.guard(exec => {
    const found = optIn(exec, entryOf)
    return found && denial(found)
  })
}
