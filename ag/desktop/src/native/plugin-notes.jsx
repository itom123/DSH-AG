import { tr } from '../i18n.ts'

// Two optional DSH bundles act beyond the conversation once switched on. DSH
// says so nowhere, so their pages and the moment of switching on say it here.
// Neither does anything before the person's next choice: the overlay makes
// auto-resume ask every time (runtime/ag-ui/quit-inspection.mjs), and
// translation starts when reasoning is expanded.
export const bundleNotes = {
  '@deepseek-ai/dsh-session-auto-resume': {
    title: '会话续跑已开启',
    body: 'AG_> 退出时仍在工作的会话，会在下次启动时列在右上角的卡片中。每次都由你选择是否继续；每个继续的会话都会产生新的模型请求，可能计费。'
  },
  '@deepseek-ai/dsh-experimental-cot-translation-bundle': {
    title: '思考过程翻译已开启',
    body: '展开模型的思考内容时，这段文字会发送到微软 Bing 翻译；若在插件设置中选择 Google，则发送到 Google 翻译。内容可能包含私有代码和对话细节。这些服务由第三方提供，不属于 AG。'
  }
}

/** Notes on DSH's Plugins page, through the slots that page declares. */
export function installPluginNotes(ctx, React, { Modal, Button }) {
  const { createElement: h } = React
  const Note = ({ text }) => (
    <p className="ag-plugin-note" role="note">
      {tr(text)}
    </p>
  )
  // DSH's page describes DeepSeek search, which AG does not carry.
  ctx.slots.inject('plugins.item.preview', () =>
    ctx.slots.register({ name: 'plugins.item.preview', key: 'web-search' }, () => (
      <Note text="AG_> 不含网页搜索服务，“自动”不会搜索网页。请选择已链接的搜索工具，或选择“不使用网页搜索”。" />
    ))
  )
  ctx.slots.inject('plugins.bundle.settings', () =>
    ctx.slots.register(
      { name: 'plugins.bundle.settings', id: 'ag-plugin-note', order: -10 },
      ({ subject }) => {
        const note = subject.kind === 'bundle' ? bundleNotes[subject.pkg.name] : undefined
        return note ? <Note text={note.body} /> : null
      }
    )
  )
  for (const [key, note] of Object.entries(bundleNotes))
    ctx.slots.inject('plugins.bundle.activation', () =>
      ctx.slots.register({ name: 'plugins.bundle.activation', key }, ({ onDismiss, onOpenDetails }) => (
        <Modal
          open
          title={tr(note.title)}
          closeLabel={tr('关闭')}
          onClose={onDismiss}
          footer={
            <>
              <Button variant="ghost" onClick={onOpenDetails}>
                {tr('打开插件页')}
              </Button>
              <Button variant="primary" data-modal-autofocus onClick={onDismiss}>
                {tr('知道了')}
              </Button>
            </>
          }
        >
          <p>{tr(note.body)}</p>
        </Modal>
      ))
    )
}
