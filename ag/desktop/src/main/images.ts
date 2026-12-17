import { randomUUID } from 'node:crypto'
import { linkSync, lstatSync, realpathSync, unlinkSync, type BigIntStats } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { issue, Problem } from '../shared.ts'
import { allowedWallets, errorFor, object, smallJSON, type Connection } from './client.ts'
import { imagePriceText } from './catalog.ts'
import type { HostConfig } from './native.ts'
import { boundedFile, checksum, workspace } from './files.ts'

const requesters = ['chat', 'graph', 'graph-child', 'subagent'] as const
export type ImageReview = {
  priceText?: string
  requester: (typeof requesters)[number]
  tier: '1K' | '2K'
  group: string
  model: string
  prompt: string
  size: string
  destination: string
}
type ImageOperation = {
  // 'permission': the session's sandbox or approval mode changed since the call.
  valid: (signal: AbortSignal, delivery?: boolean) => Promise<boolean | 'permission'>
  graphReview?: () => boolean
  submitted: () => void
  review?: (pending: boolean) => void
  failed?: (mayHaveBeenBilled: boolean) => void
  // AG withdrew this group's image permission and its listing was forgotten.
  withdrawn?: () => void
}
export type ImageHost = {
  approve: (request: ImageReview, signal: AbortSignal) => Promise<boolean>
  normalize: (image: Buffer) => Buffer
}
const maxFile = 16 * 1024 * 1024
const allowed = ['1024x1024', '1536x1024', '1024x1536'] as const

// Check dimensions before asking the OS decoder for a bitmap. Only static
// PNG/JPEG go through this path, never links, HTML, SVG or a data URI.
function bounds(bytes: Buffer) {
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    let pos = 2
    while (pos + 8 < bytes.length && bytes[pos] === 0xff) {
      while (bytes[pos] === 0xff) pos++
      if (pos + 8 > bytes.length) break
      const marker = bytes[pos++]
      const size = bytes.readUInt16BE(pos)
      if (size < 2 || pos + size > bytes.length || marker === 0xda || marker === 0xd9) break
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (size < 8) break
        return [bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3)]
      }
      pos += size
    }
  }
  throw new Problem('protocol')
}
export function decodedPicture(data: unknown, normalize: ImageHost['normalize']) {
  const rows = object(data).data
  if (!Array.isArray(rows) || rows.length !== 1) throw new Problem('protocol')
  const row = object(rows[0])
  const encoded = row.b64_json
  if (
    row.url ||
    typeof encoded !== 'string' ||
    encoded.length % 4 ||
    encoded.length > 4 * Math.ceil(maxFile / 3) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
  )
    throw new Problem('protocol')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > maxFile || bytes.toString('base64') !== encoded) throw new Problem('protocol')
  const [width, height] = bounds(bytes)
  if (width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > 8388608)
    throw new Problem('limit')
  const png = normalize(bytes)
  if (
    !png?.length ||
    png.length > maxFile ||
    png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    bounds(png).join('x') !== width + 'x' + height
  )
    throw new Problem('protocol')
  return { png, width, height }
}

function identifiable(info: BigIntStats) {
  return (
    typeof info.ino === 'bigint' &&
    info.ino !== 0n &&
    typeof info.dev === 'bigint' &&
    typeof info.birthtimeNs === 'bigint'
  )
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return identifiable(a) && a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs
}

function directory(root: string) {
  try {
    const info = lstatSync(root, { bigint: true })
    if (info.isDirectory() && realpathSync.native(root) === root) return info
  } catch {
    // No local paths in failures.
  }
  throw new Problem('workspace')
}

// An early collision can stop a charge. Only the exclusive link below
// decides whether we can publish, even if this name was free earlier.
function requireVacant(path: string, folder: BigIntStats) {
  if (!sameFile(folder, directory(dirname(path)))) throw new Problem('changed')
  try {
    if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return
  } catch {
    // Unknown availability must not be taken as an absent file.
  }
  throw new Problem('imageSaveUnavailable')
}

// Exercise the actual save operations with two private temporary names
// before charging. Never reserve or write the approved PNG during the check.
// Neither rename (can replace) nor copy (can expose partial data) is safe
// as a fallback when the workspace does not support hard links.
async function savePicture(
  destination: string,
  folder: BigIntStats,
  checkRoute: () => void,
  picture: 'check' | { png: Buffer; confirm: () => Promise<void>; confirmReadback: boolean }
) {
  const root = dirname(destination)
  const temporary = () => join(root, '.ag-' + randomUUID() + '.tmp')
  const stage = temporary()
  const target = picture === 'check' ? temporary() : destination
  const bytes = picture === 'check' ? Buffer.from(randomUUID()) : picture.png
  const digest = checksum(bytes)
  let owner: BigIntStats | undefined
  let linked = false
  let staged = false

  // Keep the last identity check and the directory operation in the same
  // turn. Node has no portable atomic unlink-if-inode-matches operation.
  function inspect(path: string, links?: bigint) {
    if (!sameFile(folder, directory(root))) throw new Problem('changed')
    const stat = lstatSync(path, { bigint: true })
    if (!owner || !stat.isFile() || !sameFile(owner, stat) || (links !== undefined && stat.nlink !== links))
      throw new Problem('changed')
    return stat
  }
  function contained(path: string) {
    const stat = inspect(path, 1n)
    if (dirname(realpathSync.native(path)) !== root) throw new Problem('changed')
    return stat
  }
  function discard(path: string) {
    try {
      inspect(path)
      unlinkSync(path)
    } catch {
      // Missing, replaced or inaccessible. Never retry by name alone.
    }
  }
  async function verify(path: string) {
    const before = contained(path)
    if (before.size !== BigInt(bytes.length) || checksum(await boundedFile(path, bytes.length)) !== digest)
      throw new Problem('changed')
    return before
  }
  function unchanged(path: string, before: BigIntStats) {
    checkRoute()
    const after = inspect(path, 1n)
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs)
      throw new Problem('changed')
  }
  checkRoute()
  if (picture === 'check') requireVacant(destination, folder)
  else if (!sameFile(folder, directory(root))) throw new Problem('changed')
  try {
    const file = await open(stage, 'wx', 0o600)
    try {
      owner = await file.stat({ bigint: true })
      staged = true
      contained(stage)
      checkRoute()
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    const verified = await verify(stage)
    if (picture !== 'check') await picture.confirm()
    unchanged(stage, verified)
    linkSync(stage, target)
    linked = true
    inspect(target, 2n)
    inspect(stage, 2n)
    unlinkSync(stage)
    staged = false
    const published = await verify(target)
    if (picture !== 'check' && picture.confirmReadback) await picture.confirm()
    unchanged(target, published)
    if (picture === 'check') {
      unlinkSync(target)
      linked = false
      requireVacant(stage, folder)
      requireVacant(target, folder)
    }
  } catch (error) {
    if (linked) discard(target)
    if (staged) discard(stage)
    if (picture === 'check') {
      checkRoute()
      throw new Problem('imageSaveUnavailable')
    }
    // Do not expose filesystem errors containing either local path.
    throw error instanceof Problem ? error : new Problem('changed')
  }
}

// No renderer command exposes this operation. The active DSH tool sends its
// own session's group. A fresh main-process confirmation is required even
// with full tool access. Never retry a metered image operation.
export async function generatePicture(
  config: HostConfig,
  host: ImageHost,
  input: Record<string, unknown>,
  cancel: AbortSignal,
  operation: ImageOperation
) {
  const { connection: c } = config
  const signal = AbortSignal.any([cancel, c.signal])
  const { group, model, prompt } = input
  const size = allowed.find(value => value === input.size)
  const requester = requesters.find(value => value === input.requester)
  if (
    !requester ||
    typeof group !== 'number' ||
    !Number.isSafeInteger(group) ||
    typeof model !== 'string' ||
    !size ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    [...prompt].length > 4000 ||
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(prompt)
  )
    throw new Problem('invalid')
  let submitted = false
  let deliveryGuard: ReturnType<Connection['imageDeliveryGuard']> | undefined
  const employee = 'employeeRoute' in c
  const sameGrant = employee ? () => !c.signal.aborted : c.catalogGuard?.(group, false)
  function check() {
    if (signal.aborted) throw new Problem('cancelled')
    const id = Number(group)
    if ('employeeRoute' in c) {
      c.check('images')
      if (
        group !== c.groupId ||
        group !== config.group ||
        (!submitted && !c.imageAccess(id)?.includes(String(model)))
      )
        throw new Problem('imageDenied')
      return { group: c.group, keyId: undefined, expired: false }
    }
    if (sameGrant && !sameGrant()) throw new Problem('changed')
    const match = (c.wallets?.() ?? allowedWallets(c.session)).find(w => w.groupId === id && w.keyId)
    if (c.paused(id)) throw new Problem('keyPaused')
    const state = submitted ? deliveryGuard?.() : undefined
    const expired = state === 'expired' && sameGrant?.() === true
    if (!match || state === false || (!expired && !c.imageAccess(id)?.includes(String(model))))
      throw new Problem('model')
    return { ...match, expired }
  }
  const route = check()
  if (!employee && !c.supportsImage(group, model, size)) throw new Problem('imageDenied')
  const tier = size === '1024x1024' ? '1K' : '2K'
  const quote = employee ? c.imageQuote(model, size) : undefined
  if (employee && !quote) throw new Problem('imageDenied')
  const personalPrice = employee ? undefined : c.imagePrice?.(group, model)
  // Compare every disclosed tier, including omissions and status changes.
  // EmployeeRoute separately binds its exact quote to the original deadline.
  const terms = JSON.stringify(personalPrice)
  const display = employee ? quote?.priceText : personalPrice && imagePriceText(personalPrice, tier)
  const current = employee ? c.reviewGuard() : c.catalogGuard?.(group, true, 'review')
  const quoted = employee ? undefined : c.catalogStatus?.(group).revision
  const checkQuote = () => {
    if (
      (current && !current()) ||
      (quoted && !personalPrice) ||
      (!employee && JSON.stringify(c.imagePrice?.(group, model)) !== terms)
    )
      throw new Problem('catalogChanged')
  }
  // The native tool passes its registered session workspace independently
  // of the model arguments. Never default to a different launch workspace.
  if (
    typeof input.workspace !== 'string' ||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(input.workspace)
  )
    throw new Problem('workspace')
  const root = await workspace(input.workspace)
  const folder = directory(root)
  if (!identifiable(folder)) throw new Problem('imageSaveUnavailable')
  const destination = join(root, 'AG-' + randomUUID() + '.png')
  function checkRoute() {
    const live = check()
    if (live.keyId !== route.keyId) throw new Problem('changed')
    return live.expired
  }
  // The OS dialog may outlive a permission, workspace or route change.
  // Ask the originating Host to check the in-flight DSH agent again. No
  // renderer supplies the answer. Recheck after the possibly slow response.
  async function confirmScope(sent = false) {
    const expired = checkRoute()
    if (employee && !sent) checkQuote()
    // Only a decoded response can use the captured Host assignment. Personal
    // delivery additionally needs this grant's clock-only expiry, never a
    // missing model, replacement listing or explicit denial.
    const scope = await operation.valid(
      AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      sent && submitted && (employee || expired)
    )
    if (employee && !sent) checkQuote()
    // Read-only or another approval mode: say so, never that a file moved.
    if (scope === 'permission') throw new Problem(sent ? 'imageNotSaved' : 'imageSession')
    if (!employee) checkRoute()
    if (scope !== true || (await workspace(root)) !== root || !sameFile(folder, directory(root)))
      throw new Problem('changed')
    checkRoute()
  }
  await confirmScope()
  checkQuote()
  operation.review?.(true)
  try {
    if (
      !(await host.approve(
        {
          requester,
          group: route.group,
          model,
          prompt,
          size,
          tier,
          ...(display ? { priceText: display } : {}),
          destination
        },
        signal
      ))
    )
      throw new Problem('cancelled')
  } finally {
    operation.review?.(false)
  }
  // No test writes until the dialog and the live session both allow it.
  // Access can refresh a grant. Check storage first, then revalidate after
  // both asynchronous operations, immediately before the only submission.
  await confirmScope()
  await savePicture(destination, folder, checkRoute, 'check')
  checkRoute()
  checkQuote()
  if (employee) {
    await c.refreshCatalog()
    checkQuote()
  } else if (quoted) {
    await c.models(signal, group, 'refresh')
    checkQuote()
  }
  const token = employee ? undefined : await c.access(group, false)
  await confirmScope()
  requireVacant(destination, folder)
  checkQuote()
  const listing = employee ? undefined : c.imageListing(group)
  if (!employee) {
    deliveryGuard = c.imageDeliveryGuard?.(group, model)
    if (deliveryGuard && deliveryGuard() !== 'live') throw new Problem('catalogChanged')
  }
  const active = AbortSignal.any([signal, AbortSignal.timeout(180000)])
  let status = 0
  const personalRequest = async (c: Connection, token: string) => {
    const body = JSON.stringify(c.submission(group, 'image', { model, prompt, size, n: 1, response_format: 'b64_json' }))
    // Validation is still pre-submission. Once committed, uncertainty must
    // never become an automatic retry of this metered image request.
    commit()
    const r = await fetch(c.origin + '/v1/images/generations', {
      method: 'POST',
      redirect: 'error',
      signal: active,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body
    })
    status = r.status
    if (!r.ok) {
      // On this endpoint a 403 DESKTOP_GROUP_DENIED refuses only the group's
      // image permission, which can change after the catalogue check. It says
      // nothing about the group's chat access, so it is never shown as noGroup.
      const data: Record<string, unknown> = await smallJSON(r, 65536).catch(() => ({}))
      const reason = errorFor(status, data)
      if (status !== 403 || reason !== 'noGroup') throw new Problem(reason)
      // Only the broker's own refusal (C desktop/http.go fail) withdraws the
      // listing this request was checked against, so no later turn offers it.
      if (data.reason === 'DESKTOP_GROUP_DENIED' && c.withdrawImages(group, token, listing))
        operation.withdrawn?.()
      throw new Problem('imageDenied')
    }
    if (!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type') ?? '')) {
      await r.body?.cancel()
      throw new Problem('protocol')
    }
    return smallJSON(r, 23 * 1024 * 1024)
  }
  const commit = () => {
    operation.submitted()
    submitted = true
  }
  try {
    // Pass the exact approval snapshot to the signed dispatcher. Only the
    // pre-send path compares price versions. Delivery still checks the live
    // session, image entitlement, workspace and exclusive file publication.
    const data = employee
      ? await c.image({ model, prompt, size }, active, quote!, {
          review: operation.graphReview,
          submitted: commit
        })
      : await personalRequest(c, token!)
    if (employee) status = 200
    const { png, width, height } = decodedPicture(data, host.normalize)
    await confirmScope(true)
    await savePicture(destination, folder, checkRoute, {
      png,
      confirm: () => confirmScope(true),
      confirmReadback: !employee
    })
    return { path: destination, width, height, model }
  } catch (error) {
    operation.failed?.(submitted && (!status || (status >= 200 && status < 300) || status >= 500))
    // Fetch can reject late with a fresh AbortError. The combined signal
    // retains the first reason even if Stop followed the request deadline.
    if (
      !status &&
      active.aborted &&
      (error === active.reason || (error instanceof Error && error.name === 'AbortError'))
    )
      throw new Problem(issue(active.reason, 'cancelled'))
    throw error
  } finally {
    if (submitted && (!sameGrant || sameGrant())) config.onUsage(group, status)
  }
}
