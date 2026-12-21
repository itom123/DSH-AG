// Catalog-only regression. These isolated OAuth accounts have no upstream
// credentials. A model request here would be a test bug.
import { output as reviewRoot } from '../../scripts/runtime.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { connect } from './flow.mjs'
import { request, revoke } from '../../src/main/client.ts'

export default async function subscriptions(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:\d+$/)
  const login = await ctx.call('/auth/login', { email: 'catalog@example.test', password: ctx.password })
  const userToken = login.access_token
  ctx.secrets.push(userToken)
  const user = await ctx.call('/auth/me', undefined, userToken)
  const groups = await ctx.call('/groups/available', undefined, userToken)
  assert.deepEqual(groups.map(g => g.platform).sort(), ['anthropic', 'composite', 'openai'])
  const report = {
    site: 'isolated',
    accountType: 'oauth',
    modelMapping: 'absent',
    upstreamCredentials: false,
    groups: []
  }
  const keys = async () => (await ctx.call('/keys', undefined, userToken)).items
  for (const group of groups) {
    assert.equal(group.is_exclusive, true)
    const proof = { platform: group.platform, exclusive: true }
    const check = await ctx.call(
      '/desktop/catalog',
      { group_id: group.id, expected_user_id: user.id },
      userToken
    )
    assert.deepEqual(check, { status: 'available' })
    proof.check = check.status
    assert.equal((await keys()).length, 0)
    proof.checkDidNotIssueKey = true
    const session = await connect({ ...ctx, user, userToken, group })
    try {
      assert.equal(session.session.account.platform, group.platform)
      assert.equal(session.session.account.groupId, group.id)
      const ids = (await session.models()).map(m => m.id).sort()
      assert.ok(ids.length > 0 && new Set(ids).size === ids.length)
      assert.equal(
        ids.some(id => id.startsWith('claude-')),
        group.platform !== 'openai'
      )
      assert.equal(
        ids.some(id => id.startsWith('gpt-')),
        group.platform !== 'anthropic'
      )
      assert.ok(
        ids.every(id => /^(claude-|gpt-)/.test(id) && !id.startsWith('gpt-image-') && !id.includes('*'))
      )
      proof.models = ids
      session.session.renewAt = 0
      assert.deepEqual((await session.models()).map(m => m.id).sort(), ids)
      assert.equal(session.session.account.platform, group.platform)
      proof.stableAfterRefresh = true
      const u = await session.usage()
      assert.equal(u.requests, 0)
      proof.requests = u.requests
      assert.equal(u.cost, 0)
    } finally {
      await session.stop()
      await revoke(ctx.site, session.session.refresh)
      await assert.rejects(
        request(ctx.site, '/v1/models', new AbortController().signal, undefined, session.session.access),
        err => err.code === 'expired'
      )
      assert.equal((await keys()).length, 0)
      proof.revoked = true
    }
    report.groups.push(proof)
    console.log('Native catalog', group.platform, proof.models.length, 'no upstream requests')
  }
  const names = platform => report.groups.find(g => g.platform === platform).models
  assert.deepEqual(names('composite'), [...names('anthropic'), ...names('openai')].sort())
  const out = ctx.evidence ?? join(reviewRoot, 'evidence')
  await mkdir(out, { recursive: true })
  await writeFile(join(out, 'subscriptions.json'), JSON.stringify(report, null, 2) + '\n')
}
