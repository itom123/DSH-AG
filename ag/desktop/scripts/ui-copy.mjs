// Stage only reviewed edits. A new upstream build stops packaging until
// matched, tested or retired. Keep the source installation unmodified.
import { AGUpdateRow } from './update-ui.mjs'
import { approvalUI, permissionCommand } from './approval-ui.mjs'
import { runningActivity, turnFeedback } from './indicator-ui.mjs'
import { chatMedia, commandClient, supportEntries } from './workbench-ui.mjs'
import { heldNotice, heldPrefix, markHeldPrefix } from '../src/native/held-drafts.mjs'
import { recoveryHost } from './recovery.mjs'
import { marketDisplay } from './market-display.mjs'
import { createHash } from 'node:crypto'
import { realpathSync, readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { parse as parseModule } from 'acorn'
import { permissions } from '../runtime/presets.mjs'
const sha = data => createHash('sha256').update(data).digest('hex')
function replace(text, match, updated, count = 1) {
  assert.equal(text.split(match).length - 1, count, 'Check native client label ' + match)
  return text.split(match).join(updated)
}
// The desktop owns its installed version. Never connect DSH's updater or
// expose the upstream prerelease channel, even when clicked repeatedly.
function releaseText(root = document.documentElement) {
  const { agLocale, agVersion, agEdition, agMode, agBuild } = root.dataset
  const zh = agLocale === 'zh'
  const line = ['AG Desktop']
  if (agEdition === 'managed') line.push(zh ? '员工版' : 'Managed')
  if (agEdition === 'personal') line.push(zh ? '个人版' : 'Personal')
  if (agMode === 'development') line.push(zh ? '开发构建' : 'Development')
  if (agMode === 'review') line.push(zh ? '验收构建' : 'Review')
  line.push(agVersion || (zh ? '版本未知' : 'Version unavailable'))
  line.push(
    agBuild ? (zh ? '构建标识 ' : 'Build ID ') + agBuild : zh ? '构建标识未知' : 'Build ID unavailable'
  )
  return line.join(' · ')
}

export function generalSettings(source) {
  const start = source.indexOf('const UNLOCK_CLICKS_REQUIRED=5;function CurrentVersionRow(')
  const end = source.indexOf('var DeveloperToolsRow_module_css_default=', start)
  assert.ok(start > 0 && end > start && source.slice(start, end).includes('const version=`0.3.0-rc.4`;'))
  source = replace(
    source,
    source.slice(start, end),
    releaseText +
      '\n' +
      AGUpdateRow +
      '\nfunction CurrentVersionRow(){' +
      'return(0,react_jsx_runtime.jsx)(AGUpdateRow,{})}'
  )
  source = replace(source, 'const carrier=globalThis.dshDesktop;', 'const carrier=void 0;')
  // Retain the local reload action and dismissal. The upstream service and
  // page revisions are implementation details, not Desktop update channels.
  const transitions =
    'children:(0,react_jsx_runtime.jsxs)(`div`,{className:HostReleasePrompt_module_css_default.transitions,'
  const notice = source.indexOf(transitions)
  const last = source.indexOf('})}const zh={', notice)
  assert.ok(notice > 0 && last > notice && source.slice(notice, last).endsWith('done:false})]})'))
  source = replace(source, source.slice(notice, last), 'children:null')
  source = replace(
    source,
    '"general.group.updates":`Version and updates`',
    '"general.group.updates":`AG_> version and updates`'
  )
  source = replace(
    source,
    '"general.group.updates":`版本与更新`',
    '"general.group.updates":`AG_> 版本与更新`'
  )
  const data = 'function DataGroup({renderSlot}){return renderSlot(`settings.general.group.data.item`,{})}'
  source = replace(
    source,
    data,
    'function DataGroup({renderSlot,agImport}){return(0,react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment,{children:[' +
      'renderSlot(`settings.general.group.data.item`,{}),agImport?.()&&(0,react_jsx_runtime.jsx)("p",{' +
      'className:DeveloperToolsRow_module_css_default.description,children:document.documentElement.dataset.agLocale==="zh"?' +
      '"可手动选择本机的 DeepSeek 对话导出文件。导入会在所选工作区创建会话，请先核对来源和内容。":' +
      '"Choose a local DeepSeek chat export to import. Check its source and contents first. Importing creates sessions in the selected workspace."})]})}'
  )
  const slot = 'id:`data`,order:50,label:()=>t(`general.group.data`),'
  return replace(
    source,
    slot,
    slot +
      'inject:()=>({agImport:()=>ctx.slots.entries("settings.general.group.data.item").some(e=>e.options.id==="deepseek-chat-import")}),'
  )
}

// Only the saved Always allow choice is removed. The denied list uses the
// same labels under retryApproval, so match each complete locale entry.
export function savedAppPermission(source) {
  for (const [before, after] of [
    ['revoke:`Ask again`', 'revoke:`Remove saved permission`'],
    [
      'revoked:`Saved permission removed; future requests will ask again`',
      'revoked:`“Always allow” removed. Conversations that already have access can still use this app.`'
    ],
    ['revoke:`再次询问`', 'revoke:`移除已保存的权限`'],
    [
      'revoked:`已移除已保存的权限，后续请求将再次询问`',
      'revoked:`已移除「始终允许」。已获授权的会话仍可使用此应用。`'
    ]
  ])
    source = replace(source, before, after)
  return source
}
// Plugins → Web search and fetch. AG composes no web search service, so
// Automatic keeps web_search off (runtime/ag-ui/managed.mjs) and the DeepSeek
// providers are withdrawn. The stock Automatic hint and guide recommend them,
// and a saved choice that no longer resolves read as "(not loaded)". Menus,
// staging, Save and Discard stay native: nothing is written until Save.
export const webCopy = {
  en: {
    agAuto: 'Automatic: no web search',
    agAutoHint:
      'AG_> includes no web search service, so web_search stays off. Automatic never picks a provider for you, ' +
      'not even one you installed. To let the model search, choose a search tool you linked in /mcp or another ' +
      'provider in this menu, then Save. web_fetch is unaffected.',
    agWithdrawn: '{id} (withdrawn)',
    agSearchWithdrawn:
      'AG_> no longer includes DeepSeek search, so this saved choice sends nothing and web_search reports that ' +
      'search is off. Choose No web search or a search tool you linked in /mcp, then Save.',
    agFetchWithdrawn:
      'AG_> no longer includes the DeepSeek Fetch API, so this saved choice sends nothing and web_fetch reports ' +
      'that fetching is off. Choose Direct fetch, then Save.',
    agMissing: '{id} (not available)',
    agMissingHint:
      'This saved provider is not loaded now, so nothing is sent and the tool reports an error. Reconnect it in ' +
      '/mcp or turn its plugin back on, or choose another provider, then Save.'
  },
  zh: {
    agAuto: '自动选择：不使用网页搜索',
    agAutoHint:
      'AG_> 不提供网页搜索服务，因此不会启用 web_search。「自动选择」不会替你选用任何提供方，包括你安装的插件。' +
      '如需让模型搜索网页，请在此菜单中选择你在 /mcp 链接的搜索工具或其他提供方，然后保存。web_fetch 不受影响。',
    agWithdrawn: '{id}（已停用）',
    agSearchWithdrawn:
      'AG_> 已不再包含 DeepSeek 搜索，因此这个已保存的选择不会发送任何内容，web_search 会提示搜索已关闭。' +
      '请选择「不使用网页搜索」或你在 /mcp 链接的搜索工具，然后保存。',
    agFetchWithdrawn:
      'AG_> 已不再包含 DeepSeek Fetch API，因此这个已保存的选择不会发送任何内容，web_fetch 会提示获取已关闭。' +
      '请选择「本机直接获取」，然后保存。',
    agMissing: '{id}（不可用）',
    agMissingHint:
      '该提供方当前未加载，因此不会发送任何内容，工具会报错。请在 /mcp 重新连接或重新启用它的插件，或改选其他提供方，然后保存。'
  }
}
// Both run inside the staged client, so they name the withdrawn ids
// (WITHDRAWN in managed.mjs) and AG's own entries literally.
export function webLabel(t, option, name) {
  if (['deepseek-search-api', 'deepseek-official', 'deepseek-fetch-api'].includes(option.id))
    return t('agWithdrawn', { id: name })
  return option.missing ? t('agMissing', { id: name }) : name
}
export function webChoice(t, section, capability, described) {
  const id = section.selected
  if (id === '') return { description: capability === 'search' && section.auto ? t('agAutoHint') : described }
  if (['deepseek-search-api', 'deepseek-official', 'deepseek-fetch-api'].includes(id))
    return { description: t(capability === 'search' ? 'agSearchWithdrawn' : 'agFetchWithdrawn') }
  if (section.options.some(option => option.id === id && option.missing))
    return { description: t('agMissingHint') }
  const own = id === 'ag-no-search' || id.startsWith('ag-mcp:')
  return section.kind === 'plugin' && !own
    ? { description: described, hint: t('pluginProviderHint') }
    : { description: described }
}
export function webSettings(source) {
  for (const [language, copy] of Object.entries(webCopy)) {
    const head = 'const ' + language + '={'
    source = replace(source, head, head + JSON.stringify(copy).slice(1, -1) + ',')
  }
  source = replace(
    source,
    'return option.missing?t(`providerMissing`,{id:name}):name}',
    'return(' + webLabel + ')(t,option,name)}'
  )
  const auto = 't(field===`searchProvider`?"agAuto":`providerAuto`)'
  source = replace(source, 'label:t(`providerAuto`)}', 'label:' + auto + '}')
  source = replace(
    source,
    'valueLabel:current===void 0?t(`providerAuto`)',
    'valueLabel:current===void 0?' + auto
  )
  source = replace(
    source,
    'description:searchAuto?t(`searchAutoHint`):describe(search),hint:search.kind===`deepseek`||searchAuto?(0,react_jsx_runtime.jsx)(`a`,{className:WebSearchCard_module_css_default.link,href:t(`searchGuideUrl`),target:`_blank`,rel:`noopener noreferrer`,children:t(`searchGuide`)}):search.kind===`plugin`?t(`pluginProviderHint`):void 0',
    '...(' + webChoice + ')(t,search,"search",describe(search))'
  )
  return replace(
    source,
    'description:describe(fetch),hint:fetch.kind===`plugin`?t(`pluginProviderHint`):void 0',
    '...(' + webChoice + ')(t,fetch,"fetch",describe(fetch))'
  )
}
// One subscription per chat client, including while a different session is
// selected. These are local observations, not part of DSH's durable totals.
// This function ships verbatim in the client.
function reviewUsageStore(ctx, createStore, api) {
  const store = createStore(new Map())
  ctx.effect(() => {
    // Employee preload intentionally omits the personal session listener.
    // Shared quota is authoritative. Never infer a review count from it.
    if (api?.employee === true) return () => {}
    const off = api?.onReviewUsage?.(({ session, tokens }) => {
      const next = new Map(store.getSnapshot())
      const previous = next.get(session)
      const sum = (previous?.total ?? 0) + (tokens ?? 0)
      const known = Number.isSafeInteger(tokens) && tokens > 0 && Number.isSafeInteger(sum)
      next.set(session, {
        total: known ? sum : previous?.total,
        partial: !known || !!previous?.partial
      })
      store.set(next)
    })
    return typeof off === 'function' ? off : () => {}
  })
  return store
}

// A sibling of the native breakdown, never one of its input/output buckets.
// A session observation has no reliable turn identifier.
function usageNote({ jsx, jsxs }, t, exact, review) {
  const amount = review?.total === undefined ? undefined : exact(review.total, t)
  return jsxs('div', {
    'data-ag-usage-note': '',
    style: { marginTop: 10, overflowWrap: 'anywhere' },
    children: [
      review &&
        jsxs('div', {
          style: {
            display: 'flex',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            columnGap: 12,
            marginBottom: 6,
            fontVariantNumeric: 'tabular-nums'
          },
          children: [
            jsx('span', { children: t('agReview') }),
            jsx('span', {
              children:
                amount === undefined ? t('agUnknown') : review.partial ? t('agPartial', { amount }) : amount
            })
          ]
        }),
      t(globalThis.__AG_PRODUCT__?.employee === true ? 'agEmployeeUsageNote' : 'agUsageNote')
    ]
  })
}

const usageCopy = {
  en: {
    agAnsweringAgain: 'Continuing the reply',
    agAnsweringAgainFor: 'Continuing the reply · {duration}',
    agOutputCut: 'Step output truncated',
    agTurnEnded: 'Turn ended',
    agMain: 'Main model · {value}',
    agReview: 'Auto review · since page load',
    agPartial: '{amount} (partial)',
    agUnknown: 'Usage unavailable',
    agEmployeeUsageNote:
      'Auto review usage is unavailable here and excluded from main model totals. Context shows how full the window is. Check shared usage in Device and quota. Accepted requests may count even if they fail or stop.',
    agUsageNote:
      'Main model totals exclude Auto review. Context shows how full the window is. The service determines charges and may bill accepted requests even if they fail or stop.'
  },
  zh: {
    agAnsweringAgain: '正在接着回答',
    agAnsweringAgainFor: '正在接着回答 · {duration}',
    agOutputCut: '单步输出已截断',
    agTurnEnded: '本轮已结束',
    agMain: '主模型 · {value}',
    agReview: '自动审查 · 本次加载后',
    agPartial: '{amount}（部分）',
    agUnknown: '用量未知',
    agEmployeeUsageNote:
      '主模型用量不含自动审查。此处无法查看自动审查用量。上下文显示窗口占用。共享用量请查看「设备与额度」。已受理的请求即使失败或中止也可能计入额度。',
    agUsageNote:
      '主模型用量不含自动审查。上下文显示窗口占用。费用以服务端为准，已受理的请求即使失败或中止也可能计费。'
  }
}

export function chatClient(source) {
  // Leave the native compaction and truncation events in charge of their own rows.
  for (const [before, after] of [
    ['"message.compaction.running":`正在压缩…`', '"message.compaction.running":`正在整理上下文…`'],
    [
      '"message.maxTokens.hint":`回答被截断，已有输出保留在对话中。发送“继续”可让模型接着输出。`',
      '"message.maxTokens.hint":`本轮有一步达到了单次输出上限。已有内容会保留。请先核对工具结果，继续生成可能产生费用。`'
    ],
    [
      '"message.maxTokens.hint":`The reply was cut off; earlier output is preserved in the conversation. Send "continue" to let the model resume.`',
      '"message.maxTokens.hint":`One step reached its output limit. Earlier output is preserved. Check any tool results before continuing. Further requests may incur charges.`'
    ],
    ['"chat.deepDiving":`Deep diving`', '"chat.deepDiving":`Algorithmic Gobling`'],
    [
      '"chat.deepDivingFor":`Deep diving for {duration} ···`',
      '"chat.deepDivingFor":`Algorithmic Gobling for {duration} ···`'
    ],
    ['"chat.deepDiving":`深度求索中`', '"chat.deepDiving":`算法哥布林工作中`'],
    [
      '"chat.deepDivingFor":`深度求索中，用时 {duration} ···`',
      '"chat.deepDivingFor":`算法哥布林工作中，用时 {duration} ···`'
    ]
  ])
    source = replace(source, before, after)
  source = replace(chatMedia(source, replace), '{turns} turns {steps} steps', 'Turns {turns} · Steps {steps}')
  for (const [lang, copy] of Object.entries(usageCopy)) {
    const start = 'const ' + lang + '={'
    source = replace(source, start, start + JSON.stringify(copy).slice(1, -1) + ',')
  }
  const note = 'usageNote(react_jsx_runtime,t,exactCount'
  const inject = 'const statPillInject='
  const dialog = 'function DialogPill({stat,icon,label,text,title,titleValue,children}){'
  const tail = ']}),document.body)'
  const turnEnd = 'tokens:formatExactCount(usage.reasoningTokens,t)})})]})]})'
  const total = 't(`message.turnUsage.count`,{count:formatTokens(total,t)})'
  // One client is staged for both editions. Select the label from the
  // preload at dictionary creation, before any asynchronous profile read.
  const auth = (personal, employee) =>
    '...(globalThis.__AG_PRODUCT__?.employee===true?' +
    JSON.stringify({ 'message.failure.auth': employee }) +
    ':{' +
    personal +
    '})'
  for (const [before, after] of [
    // DSH deliberately strips AUTH details. A local pause and other 401/403
    // refusals look identical here. Keep the projection and change only its label.
    [
      '"message.failure.auth":`API key is invalid`',
      auth(
        '"message.failure.auth":`Model access denied. Check your group access in AG_> Account. If the group is paused, resume it under Devices and keys.`',
        'Model access denied. Refresh the model list or check Device and quota.'
      )
    ],
    [
      '"message.failure.auth":`API 密钥无效`',
      auth(
        '"message.failure.auth":`模型请求被拒绝。请在「AG_> 账户」核对分组权限。如果分组已暂停，可在「设备与密钥」中恢复。`',
        '模型请求被拒绝。请刷新模型目录，或查看「设备与额度」。'
      )
    ],
    ['"stats.dialog.usageTitle":`Token usage`', '"stats.dialog.usageTitle":`Main model · session`'],
    ['"stats.dialog.usageTitle":`Token 用量`', '"stats.dialog.usageTitle":`主模型 · 本会话`'],
    ['"message.turnUsage.title":`Turn usage`', '"message.turnUsage.title":`Main model · turn`'],
    ['"message.turnUsage.title":`本轮用量`', '"message.turnUsage.title":`主模型 · 本轮`'],
    ['"message.turnUsage.consumed":`Usage {total}`', '"message.turnUsage.consumed":`Main model {total}`'],
    ['"message.turnUsage.consumed":`用量 {total}`', '"message.turnUsage.consumed":`主模型 {total}`'],
    [
      inject,
      'const agReviews=(' +
        reviewUsageStore +
        ')(ctx,_deepseek_ai_dsh_client_store.createSnapshotStore,globalThis.__AG_PRODUCT__);' +
        inject
    ],
    [
      'inject:statPillInject},UsagePill)',
      'inject:agSession=>({agSession,hooks:{performanceUsage,agReviews}})},UsagePill)'
    ],
    [
      'function UsagePill({useProjection,usePerformanceUsage,t}){',
      'function UsagePill({useProjection,usePerformanceUsage,t,agSession,useAgReviews=()=>void 0}){const review=useAgReviews(rows=>rows.get(agSession));'
    ],
    [
      'if(usage===void 0||billedInputTokens(usage)===0&&usage.outputTokens===0)return null;const cacheHit=cacheHitPercent(usage);',
      'const main=usage!==void 0&&(billedInputTokens(usage)!==0||usage.outputTokens!==0);if(!main&&!review)return null;const cacheHit=main?cacheHitPercent(usage):null;'
    ],
    ['...reading(cacheHitText,null)', '...reading(t("agMain",{value:cacheHitText}),null)'],
    [
      'const total=billedInputTokens(usage)+usage.outputTokens;',
      'const total=main?billedInputTokens(usage)+usage.outputTokens:void 0;'
    ],
    [
      '...reading(' + total + ',cacheHitText)',
      't,review,...reading(t("agMain",{value:main?' + total + ':"—"}),cacheHitText)'
    ],
    ['titleValue:exactCount(total,t),children:', 'titleValue:main?exactCount(total,t):"—",children:main&&'],
    [dialog, usageNote + ';' + dialog.replace('children}', 'children,t,review}')],
    ['children' + tail, 'children,stat==="usage"&&' + note + ',review)' + tail],
    [turnEnd + tail, turnEnd + ',' + note + ')' + tail]
  ])
    source = replace(source, before, after)
  return turnFeedback(runningActivity(source, replace), replace)
}

// DSH adjudicates a slash line before any reference codec runs. Block an
// unresolved held prefix at the common Send/Enter boundary, including when
// a different command was inserted in front of it. Removing the chip or
// replacing it via the native picker leaves the regular submit path intact.
export function heldComposer(source) {
  const marker = JSON.stringify(heldPrefix)
  const read = 'text:parsed.data.text,'
  source = replace(
    source,
    read,
    read + '...Array.isArray(value.agHeldInline)&&{agHeldInline:value.agHeldInline},'
  )
  // The native snapshot stays plain. Carry refusal positions across both
  // durable writes and DSH's direct draft transfer between shells.
  const bind = 'bindDraftPersistence(write){'
  source = replace(
    source,
    bind,
    'agSaveHeld(draft){return this.agHeldInline?' +
      '{...draft,agHeldInline:this.agHeldInline.positions.slice()}:draft}' +
      bind +
      'const persist=write;write=draft=>persist(this.agSaveHeld(draft));'
  )
  source = replace(
    source,
    'const draft=from.draftSnapshot;',
    'const draft=from.agSaveHeld(from.draftSnapshot);'
  )
  const reset = 'this.recallPosition=void 0;this.cancelCommandRestore();'
  source = replace(
    source,
    reset,
    reset +
      `const held=this.projection.occurrences.find(o=>o.source===${marker});` +
      `if(held)(${markHeldPrefix})(draft,${marker},held);`
  )
  const submit = 'submit(mode=`queue`,source,allowEmpty=false){if(this.disposed)return;'
  return replace(
    source,
    submit,
    submit +
      'const inline=this.agHeldInline?.exposedEnd;' +
      `if(inline||this.projection.occurrences.some(o=>o.source===${marker})){` +
      `this.notify("error",(${heldNotice})(globalThis.document?.documentElement?.dataset?.agLocale==="zh",inline));return}`
  )
}

const receipts = [
  ['dsh-client-ui-chat', 'e5d7810390247698b94119560f46708b095d2c3901925c7118b583634f322e7a', chatClient],
  [
    'dsh-client-ui-permission-presets',
    '95969e6f447b45d0254f04fc30204bee85a79dee15a258ef48783c3a0a7b998a',
    source => {
      // The chooser and settings use different locale namespaces. Resolve both
      // at render time without changing availability, selection or risk checks.
      for (const [language, name] of [
        ['en', 'Read Only'],
        ['zh', '仅可查看']
      ]) {
        const ask = permissions('ask', language).find(x => x.id === 'permission').config.presets['always-ask']
        const label = '"preset.readOnly":`' + name + '`'
        const entries = JSON.stringify({
          'preset.agAsk': ask.name,
          'preset.agAskDescription': ask.description
        })
        source = replace(source, label, label + ',' + entries.slice(1, -1), 2)
      }
      for (const [head, render] of [
        [
          'function displayPermissionPreset(value,name,t){',
          'if(value==="always-ask"&&t)return t("preset.agAsk");'
        ],
        [
          'function optionDescription(option,t){',
          'if(option.value==="always-ask")return t("preset.agAskDescription");'
        ]
      ])
        source = replace(source, head, head + render)
      return approvalUI(source, replace)
    }
  ],
  [
    'dsh-client-ui-commands',
    '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95',
    source => commandClient(permissionCommand(source, replace), replace)
  ],
  [
    'dsh-cua',
    '565a9992d08a8990b55da3a07d6c90ebb3b0f912ad32d3a1183509df4fc1c6c0',
    source => savedAppPermission(source)
  ],
  [
    'dsh-client-ui-settings-web-search',
    '074eac601bcb09534bc7556ecb7f0029c2c46c5ebf47a25233b7d080d29d68c2',
    webSettings
  ],
  ...supportEntries(replace).map(([name, pin, render]) => [
    name,
    pin,
    name === 'dsh-client-ui-conversation' ? source => heldComposer(render(source)) : render
  ]),
  [
    'dsh-client-ui-message-feedback',
    'ebc0f6179ca5f716c46dcdd34fc668930fc2c0e7fa53042c98203d01a3865efc',
    source => {
      // Votes and bare /feedback use the same dialog. AG disables feedback
      // sharing, but a manual log export can still include these entries.
      source = replace(
        source,
        '"dialog.hint":`填写详情以帮助我们改进体验，提交内容会包括当前对话的日志`',
        '"dialog.hint":`反馈记入会话日志。提交时不会上传日志。手动导出的日志可能包含本次和之前的反馈。`'
      )
      return replace(
        source,
        '"dialog.hint":`Add details to help us improve. Your submission will include the current conversation log.`',
        '"dialog.hint":`Feedback goes in the session log. Submitting won’t upload the log. A manual export may include this and earlier feedback.`'
      )
    }
  ],
  [
    'dsh-client-ui-plugin-market',
    '280dbeafaeee0b3c7e75d8b697de80451e96fc61db7edeb0d9236b043855600b',
    source => marketDisplay(source, replace)
  ],
  [
    'dsh-client-ui-settings-general',
    'afb63b125e136bdba40356e7c833b3158fb0b6f4f034d3a0835527f390e6ecc6',
    generalSettings
  ]
]
// Browser entries are classic scripts even in packages with type "module".
// Compile only. Never retry invalid classic code under a different grammar.
export function parseClient(text, filename) {
  new Script(text, { filename, displayErrors: false })
}

// SHA-256 of sorted, LF-joined paths relative to @deepseek-ai. The two sets
// are independent of the staged directory and of the 20 transformed files.
const browserPaths = 'f6f62bbad428e1b74a2cba624156f869b129476553e62e117e0d9481206b333a'
const modulePaths = 'c4a676c1b3dfeebe6a7de279dcf35dcc073fb6f89a175e316eaad0e951766b0b'
const example = 'dsh-agent-preset/skills/dsh-doc/templates/decoration/client.js'

export function verifyClients(target, paths) {
  const vendor = join(target, 'node_modules', '@deepseek-ai')
  const agDir = join(target, 'ag-ui')
  const overlay = join(agDir, 'client.js')
  const required = new Set([
    overlay,
    join(vendor, 'dsh-client-ui-model-selection', 'lib', 'client.js'),
    join(vendor, example)
  ])
  const seen = new Set()
  const browser = []
  const modules = []
  for (const file of paths) {
    if (!file.startsWith(agDir + sep) && !file.startsWith(vendor + sep)) continue
    if (basename(file) !== 'client.js') continue
    assert.ok(!seen.has(file), 'Duplicate client: ' + file)
    seen.add(file)
    required.delete(file)
    const text = readFileSync(file, 'utf8')
    const ag = file.startsWith(agDir + sep)
    const rel = ag
      ? 'ag-ui/client.js'
      : file
          .slice(vendor.length + 1)
          .split(sep)
          .join('/')
    if (rel === example) {
      parseClient(text, file)
      continue
    }
    const folder = ag ? agDir : join(vendor, rel.split('/')[0])
    const pkg = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    const entry = pkg.exports?.['./client']
    const path = typeof entry === 'string' ? entry : entry?.default
    // Match dsh-client-modules resolveMeta, including the AG overlay.
    if (pkg.dsh?.client?.platform === 'web') {
      assert.equal(path, ag ? './client.js' : './lib/client.js', file)
      assert.equal(file, join(folder, path), file)
      parseClient(text, file)
      if (!ag) browser.push(rel)
    } else {
      assert.ok(!ag && !pkg.dsh?.client, file)
      assert.equal(pkg.type, 'module', file)
      assert.equal(path, './lib/types/client.js', file)
      assert.equal(file, join(folder, path), file)
      parseModule(text, { ecmaVersion: 'latest', sourceType: 'module', sourceFile: file })
      modules.push(rel)
    }
  }
  assert.equal(required.size, 0, 'Missing required workbench client: ' + [...required].join(', '))
  assert.equal(sha(browser.sort().join('\n')), browserPaths, 'Unexpected browser client inventory')
  assert.equal(sha(modules.sort().join('\n')), modulePaths, 'Unexpected ESM client inventory')
  return { browser: browser.length + 1, modules: modules.length, templates: 1 }
}

// A valid browser return precedes token exchange, grant storage and tool
// discovery. Keep the two static responses and all callback handling native.
export function mcpCallbackCopy(source) {
  for (const [before, after] of [
    ['<title>DSH</title>', '<title>AG_></title>'],
    ['已收到授权。可以关闭此页，回到 DSH 查看连接结果。', '已收到授权。请关闭此页，返回 AG_> 确认连接状态。'],
    [
      'Authorization received. You can close this page and check the connection in DSH.',
      'Authorization received. Close this page and return to AG_> to check the connection status.'
    ],
    ['授权未完成。请回到 DSH 重试。', '授权未完成。请返回 AG_> 查看连接状态，按需重试。'],
    [
      'Authorization was not completed. Return to DSH to try again.',
      'Authorization was not completed. Return to AG_> to check the connection status and try again if needed.'
    ]
  ])
    source = replace(source, before, after)
  return source
}

export function uiCopy(source, target, stage = false) {
  function apply([name, pin, format], asset) {
    const rel = join('node_modules', '@deepseek-ai', name, 'lib', asset)
    const original = readFileSync(join(source, rel), 'utf8')
    assert.equal(sha(original), pin, 'Review upstream ' + rel)
    const file = join(target, rel)
    assert.equal(realpathSync(file), file)
    const rendered = format(original)
    if (asset === 'client.js') parseClient(rendered, rel)
    if (stage && sha(readFileSync(file)) === pin) {
      assert.notEqual(realpathSync(join(source, rel)), file)
      assert.equal(lstatSync(file).nlink, 1)
      writeFileSync(file, rendered)
    }
    assert.equal(sha(readFileSync(file)), sha(rendered), 'Unexpected staged ' + rel)
    return { name, sourceSHA256: pin, sha256: sha(rendered) }
  }
  // Verify the Host projections on staging and inventory. Presentation
  // receipts still describe client.js only.
  apply(
    ['dsh-mcp-client', '2b75e7f32dd32674cc634eaadd62d51a2686c38eafc5cf9504089472cb39cd5b', mcpCallbackCopy],
    'index.js'
  )
  apply(
    ['dsh-mcp-account', 'd1bc7aeac8c84bf4c6eac4c19dcc1c3cf1e9f83c6d5e02d0ca91faecf1e1e18c', source => source],
    'index.js'
  )
  apply(
    [
      'dsh-session-auto-resume',
      'd2f3edf58d59578b6c2d99ed32663a264347bc9d8448804e7b108e6638059bf8',
      source => recoveryHost(source, replace)
    ],
    'index.js'
  )
  apply(
    [
      'dsh-plugin-manager',
      '38c364fab0d24b29609878cd1d0538cee4c73482ef28947c763a5dd0a1080aca',
      source => source
    ],
    'index.js'
  )
  return receipts.map(entry => apply(entry, 'client.js'))
}
