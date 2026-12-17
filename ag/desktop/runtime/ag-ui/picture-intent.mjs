// Keep explicit choices in ordinary DSH draft text. No renderer preference
// or global model setting can silently carry over into a different session.
export const pictureSizes = ['1024x1024', '1536x1024', '1024x1536']
const modelId = /^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/
export function pictureCommand(text) {
  if (typeof text !== 'string') return
  const start = /^\/image(?=[ \t\r\n]|$)[ \t]*/.exec(text)
  if (!start) return
  let end = start[0].length
  const options = {}
  let invalid = false
  for (;;) {
    const option = /^--(model|size)(?:=|[ \t]+)([^ \t\r\n]*)[ \t]*/.exec(text.slice(end))
    if (!option) break
    const [, key, value] = option
    if (
      Object.hasOwn(options, key) ||
      !(key === 'model' ? modelId.test(value) : pictureSizes.includes(value))
    )
      invalid = true
    options[key] = value
    end += option[0].length
    // A malformed prefix cannot consume the whole prompt or an arbitrary
    // number of options just to render the dock on each keystroke.
    if (invalid) break
  }
  return { end, ...options, invalid }
}

export function picturePrefix({ model, size }) {
  if ((model && !modelId.test(model)) || (size && !pictureSizes.includes(size)))
    throw Error('Invalid image options')
  return '/image ' + (model ? '--model=' + model + ' ' : '') + (size ? '--size=' + size + ' ' : '')
}

// Only direct user text may set a preference. Ignore quoted history, files,
// tool replies, role instructions and model-generated skill invocations.
export function requestedPicture(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.source?.kind !== 'user' || !Array.isArray(message.content)) continue
    const first = message.content.find(c => c.type === 'text')
    const choice = pictureCommand(first?.text)
    if (choice) return choice
  }
}
