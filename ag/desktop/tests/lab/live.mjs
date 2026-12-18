import { withStack } from './stack.mjs'
import { runInteractive } from './interactive.mjs'

try {
  await withStack(
    import.meta.dirname,
    async context => {
      // Reopen only on an explicit action in Settings. A normal close keeps
      // the disposable review's original clean-up behaviour.
      let reopen
      do {
        // A person presses Allow in a visible Edge window (interactive.mjs).
        reopen = await runInteractive(context, { visible: true })
      } while (reopen)
    },
    { workflow: true }
  )
} catch {
  console.error('Local review could not complete')
  process.exitCode = 1
}
