export type DocumentRequest = 'md' | 'txt' | 'pdf' | 'file'

// Look only at the current typed request. Prefer a missed suggestion over
// offering a file tool for source material or an ordinary Markdown reply.
// Even a positive match only enables a proposal. It never writes a file.
const negative =
  /(?:不要|不用|无需|不需要|别|禁止|不必|请勿|不想|不能|不允许).{0,20}(?:附件|文[件档]|生成|导出|保存|创建|下载|pdf|markdown|md|txt)|只(?:在.{0,6})?(?:聊天|对话|回复|回答)|\b(?:no|not|never|without|avoid|don['’]t|shouldn['’]t)\b.{0,40}\b(?:attach\w*|files?|documents?|save|create|export|generate|pdf|markdown|md|txt)\b|\b(?:chat|inline|text) only\b/
const discussion =
  /如何|怎么|怎样|为什么|教我|解释|假如|如果|比如|例如|代码|脚本|教程|举例|\b(?:how|why|explain|example|if|unless|tutorial|code|script|command)\b/
const delivery =
  /(?:汇总|合并|排版)[为成]$|(?:导出|另存|保存|存成|转成|转换为|转换成|下载|附上|打包成)(?:为|成)?$|\b(?:export|save|convert|download|attach)(?: (?:it|this|that|the (?:answer|reply|result)))?(?: as| into| to)?$/
const creation =
  /(?:生成|制作|做成|做|创建|新建|写成|整理|输出|提供|给我|发我|需要|想要|我要|交付|写)(?:为|成)?$|\b(?:generate|create|make|produce|write|provide|send|give|deliver|prepare|need|want|return)(?: me)?$|\b(?:as|into) (?:a|an)$/
const types = /(?:\.(pdf|md|txt)\b|\b(pdf|md|txt|markdown|plain text)\b|纯文本)/g

export function requestedDocument(input: string): DocumentRequest | undefined {
  const text = input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/["“「\x60]([\p{L}\d_-]{1,70}\.(?:md|pdf|txt))["”」\x60]/gu, '$1')
    .replace(
      /\x60{3}[\s\S]*?(?:\x60{3}|(?![\s\S]))|^ *>.*$|“[^”]*”|「[^」]*」|"[^"\n]*"|\x60[^\x60\n]*\x60/gm,
      ' '
    )
    .replace(/[ \t]+/g, ' ')
  if (negative.test(text)) return

  for (const part of text.split(/[\n。！？!?;；]|\. +/)) {
    for (const match of part.matchAll(types)) {
      const suffix = part.slice(match.index + match[0].length).trimStart()
      if (/^(?:to |into |as |转(?:换)?[成为])/.test(suffix)) continue
      const raw = part.slice(0, match.index)
      if (discussion.test(raw)) continue
      const prefix = (match[1] ? raw.replace(/[a-z0-9_-]+$/, '') : raw).trimEnd()
      const bare = prefix
        .replace(/(?:一?[份个张]|可下载的?|(?:^| )(?:a|an|the|downloadable))+$/, '')
        .trimEnd()
      const output =
        delivery.test(bare) ||
        /(?:导出|另存|保存).{0,20}[为成](?:[\p{Script=Han}]{1,12})?$|\b(?:export|save|convert|turn)\b.{0,45} (?:as|to|into)$/u.test(
          bare
        )
      const named =
        match[1] && /(?:创建|新建|生成|保存为|导出为|另存为|写入)\s*[\p{Script=Han}]{1,25}$/u.test(prefix)
      if (!output && !named && !creation.test(bare) && !creation.test(prefix)) continue
      if (
        /^(?:里的?|中的?|内的?|的内容|文件的|附件的|阅读器|编辑器|转换器|(?:viewer|reader|converter|parser)\b)/.test(
          suffix
        )
      )
        continue
      const kind = match[1] ?? match[2] ?? 'txt'
      if (kind === 'pdf') return 'pdf'
      if (output || match[1] || /^(?:文件|文档|附件|files?\b|documents?\b|attachments?\b)/.test(suffix))
        return kind === 'txt' || kind === 'plain text' ? 'txt' : 'md'
    }
    if (discussion.test(part)) continue
    if (
      /(?:生成|另存为|保存为|提供|做成|整理成|附上|导出|创建|输出)(?:一?[个份])?(?:可下载的?)?(?:文件|附件)(?!中|里|的)|\b(?:create|generate|provide|export|save|attach|make) (?:as )?(?:a|an) (?:downloadable )?(?:file|attachment)\b/.test(
        part
      )
    )
      return 'file'
  }
}
