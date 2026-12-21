// Settings → Tools → Skills. Each linked or discovered skill and each quick workflow has one
// checkbox, ticked when it is on. A change is only staged: Apply sends the same requests the page
// sent one at a time, and Cancel drops them. Linking a skill or turning a linked one back on still
// goes through the main process review, which asks once for every skill in the batch.

const maxLinks = 256

// What the row's checkbox shows and the request a change to it stages. `null` means the row has
// no checkbox (a native session skill or an MCP server); `op: null` means it cannot change here.
// A linked source that changed since its review runs nothing, so it reads as off, and ticking it
// asks for that review again.
export function skillChoice(row) {
  if (row.native) return null
  if (row.builtin) return { key: row.id, checked: !!row.active, op: row.active ? 'mute' : 'unmute' }
  if (row.kind !== 'skill') return null
  if (row.problem === 'changed') return { key: row.id, checked: false, op: 'enable' }
  if (row.active) return { key: row.id, checked: true, op: 'disable' }
  return { key: row.id, checked: false, op: row.problem ? null : 'enable' }
}

// The checkbox state including a staged change.
export function skillChecked(row, staged) {
  const choice = skillChoice(row)
  if (!choice) return false
  return staged.get(choice.key) === choice.op ? !choice.checked : choice.checked
}

// Stage or unstage the change for one row. Changing a row back removes its entry.
export function toggleSkill(staged, row) {
  const choice = skillChoice(row)
  if (!choice?.op) return staged
  const next = new Map(staged)
  if (next.get(choice.key) === choice.op) next.delete(choice.key)
  else next.set(choice.key, choice.op)
  return next
}

// The requests for the staged changes that still match the rows, in the order Apply sends them:
// one reviewed link for every skill to turn on, then the changes that need no review. Turning a
// skill off comes before a quick workflow returns, since a linked skill of the same name blocks it.
export function skillRequests(rows, staged) {
  const ops = { enable: [], disable: [], mute: [], unmute: [] }
  for (const row of rows) {
    const choice = skillChoice(row)
    if (choice?.op && staged.get(choice.key) === choice.op) ops[choice.op].push(choice.key)
  }
  return [
    ...(ops.enable.length ? [{ op: 'enable', ids: ops.enable }] : []),
    ...ops.disable.map(id => ({ op: 'disable', id })),
    ...ops.mute.map(id => ({ op: 'mute', id })),
    ...ops.unmute.map(id => ({ op: 'unmute', id }))
  ]
}

// More links than one review accepts. The main process refuses such a batch.
export const tooManyLinks = requests => requests.some(r => r.op === 'enable' && r.ids.length > maxLinks)

// A declined or cancelled review saves nothing: none of the requested skills is on and reviewed
// afterwards. A changed source keeps its earlier link switched on until it is reviewed again.
export const declinedLinks = (request, tools) =>
  !!request.ids &&
  !request.ids.some(id => tools.rows.some(row => row.id === id && row.active && row.problem !== 'changed'))
