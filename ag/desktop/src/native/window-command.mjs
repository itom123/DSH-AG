// Origin/top-frame ownership is checked by mountServices before this dispatcher.
export function windowCommand(ports, usable, args) {
  if (args.length !== 2) throw Error('Denied')
  const [operation, value] = args
  if ((!usable) && !(operation === 'preference' && value === undefined)) throw Error('Unavailable')
  if (operation === 'preference' && [undefined, 'ask', 'background', 'quit'].includes(value))
    return ports.preference(value)
  if (operation === 'action' && ['device', 'lock', 'restore'].includes(value)) return ports.action(value)
  throw Error('Denied')
}
