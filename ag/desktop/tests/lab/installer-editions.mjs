// The setup script of one edition, with its !ifdef branches resolved.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL('../../scripts/' + name, import.meta.url), 'utf8')

export function installerEdition(employee) {
  const name = employee ? 'AG Desktop Managed' : 'AG Desktop'
  const display = employee ? 'AG_> (Managed)' : 'AG_>'
  const peer = employee ? 'AG Desktop' : 'AG Desktop Managed'
  const expected = {
    AGEDITION: name,
    AGDISPLAY: display,
    AG_OCCUPIED: employee ? '$AGUI_AGManagedNotEmpty' : '$AGUI_AGNotEmpty'
  }
  function select(text) {
    let keep = null
    let alternate = false
    const selected = []
    for (const line of text.split(/\r?\n/)) {
      const op = line.trim()
      if (op === '!ifdef AG_EMPLOYEE' || op === '!ifndef AG_EMPLOYEE') {
        assert.equal(keep, null, 'Nested edition branch')
        keep = op === '!ifdef AG_EMPLOYEE' ? employee : !employee
        alternate = false
      } else if (keep !== null && op === '!else') {
        assert.ok(!alternate, 'Duplicate edition alternative')
        keep = !keep
        alternate = true
      } else if (keep !== null && op === '!endif') {
        keep = null
      } else {
        assert.doesNotMatch(op, /\bAG_EMPLOYEE\b/)
        if (keep !== null) assert.doesNotMatch(op, /^!(?!define |insertmacro AGCopy )/)
        if (keep !== false) selected.push(line)
      }
    }
    assert.equal(keep, null, 'Unclosed edition branch')
    return selected.join('\n')
  }
  const template = select(read('setup.nsi'))
  const lines = template.split('\n').map(line => line.trim())
  for (const [key, value] of Object.entries(expected)) {
    const definitions = lines.filter(line => line.startsWith('!define ' + key + ' '))
    assert.deepEqual(definitions, ['!define ' + key + ' "' + value + '"'])
  }
  function expand(text) {
    for (const [key, value] of Object.entries(expected)) text = text.replaceAll('${' + key + '}', () => value)
    return text
  }
  return { name, display, peer, setup: expand(template) }
}
