import { output as reviewRoot } from '../../scripts/runtime.mjs'
import { connect } from './flow.mjs'
import { nonce, revoke, errorFor } from '../../src/main/client.ts'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export default async function run(ctx) {
  const { site, call, userToken, alias, group, password, secrets } = ctx
  const receipt = {}
  const login = async name => {
    const userToken = (await call('/auth/login', { email: name + '@example.test', password })).access_token
    secrets.push(userToken)
    const user = await call('/auth/me', undefined, userToken)
    const groups = await call('/groups/available', undefined, userToken)
    return { ...ctx, user: { id: user.id }, userToken, group: groups[0], groups }
  }
  const check = async (path, token, body, method = body ? 'POST' : 'GET') => {
    const r = await fetch(site + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await r.json().catch(() => ({}))
    return { status: r.status, data }
  }
  const authorize = {
    group_id: group.id,
    code_challenge: nonce(),
    code_challenge_method: 'S256',
    redirect_uri: 'http://127.0.0.1:42361/ag/callback'
  }
  receipt.noWebSession = (await check('/api/v1/desktop/authorize', null, authorize)).status
  assert.equal(receipt.noWebSession, 401)
  receipt.missingAccount = (await check('/api/v1/desktop/authorize', userToken, authorize)).status
  assert.equal(receipt.missingAccount, 400)
  // Both users have access to the same group. Switching tabs must not grant
  // a different identity from the one shown on the consent page.
  const other = await login('other')
  assert.equal(other.group.id, group.id)
  const changed = await check('/api/v1/desktop/authorize', other.userToken, {
    ...authorize,
    expected_user_id: ctx.user.id
  })
  receipt.switchedAccount = changed.status
  assert.equal(changed.status, 409)
  assert.equal(changed.data.reason, 'DESKTOP_ACCOUNT_CHANGED')
  assert.ok(!changed.data.data?.code)
  const denied = await login('no-access')
  assert.equal(denied.groups.length, 0)
  receipt.noAccess = (
    await check('/api/v1/desktop/authorize', denied.userToken, {
      ...authorize,
      expected_user_id: denied.user.id
    })
  ).status
  assert.equal(receipt.noAccess, 403)
  const empty = await connect(await login('empty'))
  receipt.emptyModels = (await empty.models()).length
  assert.equal(receipt.emptyModels, 0)
  await revoke(site, empty.session.refresh)
  console.log('Consent denied without web login or group. No static fallback for an empty group.')
  const zero = await connect(await login('zero'))
  const result = await check('/v1/chat/completions', zero.session.access, {
    model: alias,
    stream: true,
    messages: [{ role: 'user', content: 'No charge expected' }]
  })
  receipt.zeroBalance = { status: result.status, issue: errorFor(result.status, result.data) }
  console.log('Empty balance', receipt.zeroBalance)
  assert.equal(receipt.zeroBalance.issue, 'quota')
  assert.ok(result.status >= 400 && result.status < 500)
  await revoke(site, zero.session.refresh)
  const a = await connect(ctx)
  const old = a.session
  receipt.deviceOnWeb = (await check('/api/v1/auth/me', old.access)).status
  receipt.webOnDevice = (await check('/v1/models', userToken)).status
  assert.equal(receipt.deviceOnWeb, 401)
  assert.equal(receipt.webOnDevice, 401)
  assert.deepEqual(
    (await a.models()).map(m => m.id),
    [alias]
  )
  old.renewAt = 0
  await Promise.all([a.models(), a.usage()])
  assert.ok(a.session.access !== old.access && a.session.refresh !== old.refresh)
  receipt.oldAfterRotation = (await check('/v1/models', old.access)).status
  assert.equal(receipt.oldAfterRotation, 401)
  const otherConn = await connect(other)
  assert.notEqual(otherConn.session.owner, a.session.owner)
  receipt.nonOwnerUpdate = (
    await check('/api/v1/keys/' + a.session.account.keyId, other.userToken, { status: 'inactive' }, 'PUT')
  ).status
  assert.ok([403, 404].includes(receipt.nonOwnerUpdate))
  assert.equal((await a.models()).length, 1)
  await call('/keys/' + a.session.account.keyId, { status: 'inactive' }, userToken, 'PUT')
  receipt.disabledByOwner = (await check('/v1/models', a.session.access)).status
  receipt.renewAfterDisable = (
    await check('/api/v1/desktop/token', null, {
      grant_type: 'refresh_token',
      refresh_token: a.session.refresh
    })
  ).status
  assert.equal(receipt.disabledByOwner, 401)
  assert.equal(receipt.renewAfterDisable, 401)
  assert.equal((await otherConn.models()).length, 1)
  await revoke(site, a.session.refresh)
  await revoke(site, otherConn.session.refresh)
  receipt.revoked = (await check('/v1/models', otherConn.session.access)).status
  assert.equal(receipt.revoked, 401)
  const out = ctx.evidence ?? join(reviewRoot, 'evidence')
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'permissions.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log('Account isolation, device rotation, remote disable and explicit logout verified')
}
