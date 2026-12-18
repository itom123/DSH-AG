import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { installation, newInstallation } from '../../src/main/installation.ts'
import { revoke } from '../../src/main/client.ts'
import { connect } from './flow.mjs'
import { editDevices } from './devices-ui.mjs'
import { deviceDesktop } from './devices-native.mjs'

// This fixture never starts an upstream. Run exclusively against the
// disposable PG/Redis-backed AG process created by withStack.
export default async function devices(ctx) {
  const { call, site, user, group, userToken, adminToken, password, secrets } = ctx
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(adminToken)
  secrets.push(adminToken)
  const url = '/admin/users/' + user.id + '/desktop-devices'
  const inventory = () => call(url, undefined, adminToken)
  const assign = (device_id, revision, key_ids, managed = true) =>
    call(url, { device_id, managed, revision, key_ids }, adminToken, 'PUT')
  const keys = async () => (await call('/keys', undefined, userToken)).items
  const count = async () => (await keys()).length
  const ownerKey = async (name, token) => call('/keys', { name, group_id: group.id }, token)
  const caps = await call('/desktop/capabilities')
  assert.equal(caps.device_keys, true)
  assert.equal(await count(), 0)
  await assert.rejects(() => call(url, undefined, userToken), /40[13]/)
  const a = installation(newInstallation()),
    b = installation(newInstallation())
  // An existing user's grant is enrolled without a second browser flow, new
  // credentials, or extra time on the grant. Future rotations prove possession.
  const remembered = await connect(ctx)
  const previous = remembered.session
  const eligible = await remembered.supportsRegistration()
  assert.ok(eligible)
  await Promise.all([remembered.register(a), remembered.register(a)])
  assert.ok(
    remembered.session.deviceId === a.id && remembered.session.account.keyId === previous.account.keyId
  )
  assert.equal(remembered.session.account.expires, previous.account.expires)
  assert.equal(await count(), 1)
  await assert.rejects(
    () => call('/desktop/token', { grant_type: 'refresh_token', refresh_token: remembered.session.refresh }),
    /401/
  )
  remembered.session.renewAt = 0
  await remembered.models()
  assert.equal((await remembered.device()).id, a.id)
  await revoke(site, remembered.session.refresh)
  assert.equal(await count(), 0)
  assert.notEqual(a.id, b.id)
  const first = await connect({ ...ctx, device: a })
  const view = await first.device()
  assert.ok(view.remote && !view.managed && view.id === a.id && view.keys[0].keyId > 0)
  // The mock operator in this freshly created database must also go
  // through the real AG compliance guard. No production login is accepted.
  assert.equal((await call('/auth/me', undefined, adminToken)).email, 'operator@example.test')
  await assert.rejects(inventory, /423/)
  const rules = await call('/admin/compliance', undefined, adminToken)
  assert.equal(rules.required, true)
  await call('/admin/compliance/accept', { language: 'en', phrase: rules.ack_phrase_en }, adminToken)
  const initial = await inventory()
  assert.equal(initial.devices[0].device_id, a.id)
  assert.deepEqual(initial.keys, [])
  // Renaming an auto-issued key must not turn it into a reusable personal key.
  await call('/keys/' + view.keys[0].keyId, { name: 'Local lease' }, userToken, 'PUT')
  assert.deepEqual((await inventory()).keys, [])
  await assert.rejects(() => assign(a.id, initial.revision, [view.keys[0].keyId]), /403/)
  const note = '审阅台 A'
  const saved = await first.device({ note, revision: view.revision, paused: [group.id] })
  assert.equal(saved.note, note)
  assert.ok(saved.keys[0].paused)
  await assert.rejects(() => first.device({ note: 'lost update', revision: view.revision, paused: [] }), {
    code: 'deviceConflict'
  })
  await assert.rejects(() => first.device({ note, revision: saved.revision, paused: [group.id + 100] }), {
    code: 'model'
  })
  const blocked = await fetch(site + '/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + first.session.access, 'Content-Type': 'application/json' },
    body: '{}'
  })
  assert.equal(blocked.status, 403)
  assert.equal((await blocked.json()).reason, 'DESKTOP_KEY_LOCKED')
  assert.ok((await first.models()).length > 0)
  await first.device({ note, revision: saved.revision, paused: [] })
  // An older release may have created a key without a desktop_issued_keys row.
  // Both record labels must stay outside the delegation list. An underscore in
  // the new product name is literal, so a different personal name stays usable.
  const existing = await ownerKey('AG Desktop · previous', userToken)
  assert.deepEqual((await inventory()).keys, [])
  const rename = name => call('/keys/' + existing.id, { name }, userToken, 'PUT')
  await rename('AG_> · current')
  assert.deepEqual((await inventory()).keys, [])
  await rename('AGX> · personal')
  assert.deepEqual(
    (await inventory()).keys.map(row => row.id),
    [existing.id]
  )
  await rename('编辑组 A')
  const other = (await call('/auth/login', { email: 'other@example.test', password })).access_token
  secrets.push(other)
  const foreign = await ownerKey('other', other)
  const before = await inventory()
  assert.equal(before.devices[0].note, note)
  assert.equal(before.keys.length, 1)
  assert.ok(!JSON.stringify(before).includes(existing.key))
  await assert.rejects(() => assign(a.id, before.revision, [foreign.id]), /403/)
  await assert.rejects(() => assign(a.id, before.revision, [existing.id, existing.id]), /400/)
  const adminUI = await editDevices(ctx, a.id, existing.id)
  const managed = await inventory()
  assert.deepEqual(managed.devices[0].key_ids, [existing.id])
  assert.ok(managed.managed)
  await assert.rejects(() => assign(a.id, before.revision, []), /409/)
  await assert.rejects(() => first.models(), { code: 'expired' })
  await revoke(site, first.session.refresh)
  assert.equal(await count(), 1)
  await assert.rejects(() => connect(ctx), { code: 'deviceApproval' })
  await assert.rejects(() => connect({ ...ctx, device: b }), { code: 'deviceApproval' })
  assert.equal((await inventory()).devices.length, 2)
  const after = await connect({ ...ctx, device: a })
  const active = await after.device()
  assert.ok(active.managed && active.keys[0].keyId === existing.id)
  assert.equal(active.note, note)
  assert.equal(active.keys[0].name, '编辑组 A')
  assert.equal(await count(), 1)
  assert.ok((await after.models()).length > 0)
  await after.usage()
  after.session.renewAt = 0
  await after.models()
  assert.equal(after.session.deviceId, a.id)
  const drop = await assign(a.id, managed.revision, [])
  await assert.rejects(() => after.models(), { code: 'expired' })
  await assign(a.id, drop.revision, [existing.id])
  await assert.rejects(() => after.models(), { code: 'expired' })
  await revoke(site, after.session.refresh)
  const current = await connect({ ...ctx, device: a })
  await revoke(site, current.session.refresh)
  await assert.rejects(() => current.models(), { code: 'expired' })
  assert.deepEqual(
    (await keys()).map(k => k.id),
    [existing.id]
  )
  const result = {
    groups: await supervisedGroups(ctx, a, b),
    adminUI,
    database: 'PostgreSQL',
    grants: 'Redis',
    officialDesktopClient: true,
    distinctProfiles: 3,
    existingGrantEnrolled: true,
    signedRotation: true,
    pauseAndResume: true,
    noteRoundTrip: true,
    autoKeyRenameStillExcluded: true,
    legacyAndCurrentNamesReserved: true,
    staleUpdateBlocked: true,
    foreignKeyBlocked: true,
    supervisedGrantUsesExistingKey: true,
    pendingInstallationBlocked: true,
    legacyBlocked: true,
    refreshAndCatalog: true,
    staleProofAfterRestoreBlocked: true,
    revokePreservedOwnerKey: true,
    upstreamStarted: false,
    modelCalls: 0
  }
  const dir = join(import.meta.dirname, '../../.tmp-native')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'device-supervision.json'), JSON.stringify(result, null, 2) + '\n')
  console.log('Isolated device policy, key reuse and withdrawal passed')
}

// Exercise consent ∩ supervisor policy with the real database and two signed
// installations. The native catalog fixture contains no provider credentials.
async function supervisedGroups(ctx, a, b) {
  const { call, site, adminToken, password, secrets } = ctx
  const userToken = (await call('/auth/login', { email: 'catalog@example.test', password })).access_token
  secrets.push(userToken)
  const user = await call('/auth/me', undefined, userToken)
  const groups = await call('/groups/available', undefined, userToken)
  const by = kind => groups.find(g => g.platform === kind)
  const mixed = by('composite'),
    claude = by('anthropic'),
    gpt = by('openai')
  assert.ok(groups.length === 3 && mixed && claude && gpt)
  const signIn = (device, group, extra = []) => connect({ ...ctx, userToken, user, device, group, extra })
  const logout = grant => revoke(site, grant.session.refresh)
  const url = '/admin/users/' + user.id + '/desktop-devices'
  const list = () => call(url, undefined, adminToken)
  const update = async (device, key_ids, managed = true) => {
    const { revision } = await list()
    return call(url, { device_id: device.id, revision, managed, key_ids }, adminToken, 'PUT')
  }
  const keys = async () => (await call('/keys', undefined, userToken)).items
  const make = async group => {
    const key = await call('/keys', { name: 'Studio ' + group.platform, group_id: group.id }, userToken)
    secrets.push(key.key)
    return key.id
  }
  const primary = await signIn(a, mixed, [claude, gpt])
  assert.equal((await primary.device()).note, '', 'Device note crossed accounts')
  assert.equal((await keys()).length, 1, 'Unselected groups should not provision keys')
  const [one, two] = await Promise.all([
    primary.models(undefined, claude.id),
    primary.models(undefined, claude.id)
  ])
  assert.ok(one.length && one.every(m => m.id.startsWith('claude-')))
  assert.deepEqual(one, two)
  assert.equal((await keys()).length, 2, 'Duplicate first use must bind once')
  await logout(primary)
  await logout(await signIn(b, gpt))
  assert.equal((await keys()).length, 0)
  const compositeId = await make(mixed),
    claudeId = await make(claude),
    gptId = await make(gpt)
  await update(a, [compositeId, claudeId])
  await update(b, [gptId])
  await assert.rejects(() => signIn(a, gpt, [mixed]), { code: 'deviceApproval' })
  const bounded = await signIn(a, mixed, [gpt])
  assert.deepEqual(
    (await bounded.device()).keys.map(k => k.keyId),
    [compositeId]
  )
  await assert.rejects(() => bounded.models(undefined, claude.id), { code: 'noGroup' })
  await assert.rejects(() => bounded.models(undefined, gpt.id), { code: 'noGroup' })
  await logout(bounded)
  const onA = await signIn(a, mixed, [claude, gpt])
  const onB = await signIn(b, gpt, [mixed, claude])
  const viewA = await onA.device()
  assert.deepEqual(
    viewA.keys.map(k => k.keyId),
    [compositeId, claudeId]
  )
  assert.deepEqual(
    (await onB.device()).keys.map(k => k.keyId),
    [gptId]
  )
  const catalog = async (grant, id) => (await grant.models(undefined, id)).map(m => m.id).sort()
  const [all, first, second] = await Promise.all([
    catalog(onA, mixed.id),
    catalog(onA, claude.id),
    catalog(onB, gpt.id)
  ])
  assert.ok(first.length && first.every(id => id.startsWith('claude-')))
  assert.ok(second.length && second.every(id => id.startsWith('gpt-')))
  assert.deepEqual(all, [...first, ...second].sort())
  const usage = await Promise.all([onA.usage(), onA.usage(claude.id), onB.usage()])
  assert.ok(usage.every(u => u.kind === 'balance' && u.remaining === 10))
  await call('/keys/' + gptId, { quota: 2.75 }, userToken, 'PUT')
  const capped = await onB.usage()
  assert.ok(capped.kind === 'quota' && capped.remaining === 2.75)
  assert.equal((await onA.usage()).remaining, 10)
  const saved = await onA.device({ note: 'Studio A', revision: viewA.revision, paused: [claude.id] })
  assert.deepEqual(
    saved.keys.map(k => k.paused),
    [false, true]
  )
  const narrow = await signIn(a, mixed)
  const limited = await narrow.device()
  assert.equal(limited.keys.length, 1)
  await narrow.device({ note: 'Updated A', revision: limited.revision, paused: [] })
  await logout(narrow)
  const result = await onA.device()
  assert.equal(result.note, 'Updated A')
  assert.deepEqual(
    result.keys.map(k => k.paused),
    [false, true]
  )
  const denied = await fetch(site + '/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await onA.access(claude.id)), 'Content-Type': 'application/json' },
    body: '{}'
  })
  assert.equal(denied.status, 403)
  assert.equal((await denied.json()).reason, 'DESKTOP_KEY_LOCKED')
  await onA.device({ note: result.note, revision: result.revision, paused: [] })
  onA.session.renewAt = 0
  assert.deepEqual(await catalog(onA, claude.id), first)
  await update(a, [compositeId])
  await assert.rejects(() => onA.models(), { code: 'expired' })
  await assert.rejects(() => onA.models(undefined, claude.id), { code: 'expired' })
  assert.deepEqual(await catalog(onB, gpt.id), second)
  const released = await update(a, [], false)
  assert.ok(!released.managed && released.devices.every(row => !row.key_ids?.length))
  await assert.rejects(() => onB.models(), { code: 'expired' })
  await update(a, [compositeId])
  await assert.rejects(() => signIn(b, gpt), { code: 'deviceApproval' })
  await logout(onA)
  await logout(onB)
  const desktop = await deviceDesktop(ctx, {
    user,
    userToken,
    mixed,
    claude,
    gpt,
    list,
    assign: (device, allow) => update(device, allow ? [compositeId, claudeId, gptId] : [])
  })
  assert.deepEqual(
    (await keys()).map(k => k.id).sort((x, y) => x - y),
    [compositeId, claudeId, gptId].sort((x, y) => x - y)
  )
  console.log('Three native catalogs, consent intersection and installation isolation verified')
  return {
    desktop,
    catalogs: { anthropic: first.length, openai: second.length, composite: all.length },
    sharedBalance: true,
    separateKeyLimit: true,
    primaryMustMatch: true,
    restrictedConsent: true,
    oneKeyOnConcurrentSelection: true,
    hiddenGroupPausePreserved: true,
    siblingDeviceUnaffected: true,
    releaseClearedAllAssignments: true,
    ownerKeysPreserved: 3
  }
}
