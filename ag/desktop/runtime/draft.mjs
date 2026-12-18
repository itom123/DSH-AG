// The document proposal tool. It cannot read or change files. The desktop
// validates the proposal again and owns the user-confirmed exclusive write.
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'ag-draft'
export const inject = ['tools']
export function apply(ctx) {
  ctx.tools.register(
    defineTool({
      name: 'draft_document',
      description:
        'Prepare one text, Markdown or PDF document for the user to review. Never writes to disk. After proposing a document, answer briefly in the user’s language.',
      parameters: {
        name: {
          type: 'string',
          required: true,
          description:
            'A simple filename ending in .md, .txt or .pdf, without directories. For PDF, supply Markdown in body.'
        },
        body: { type: 'string', required: true, description: 'Complete document content.' }
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }]
      },
      async execute({ name, body }) {
        if (
          !body.trim() ||
          Buffer.byteLength(body) > 131072 ||
          name.length > 120 ||
          !/^[^./\\:]+\.(md|txt|pdf)$/i.test(name)
        )
          return 'invalid_draft'
        return 'draft_ready_for_review'
      }
    })
  )
}
