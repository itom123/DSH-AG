import { pair } from '../../src/main/pair.ts'
import { Connection } from '../../src/main/client.ts'
import assert from 'node:assert/strict'
export async function connect({ site, user, group, userToken, call, secrets, device, extra = [] }) {
  const s = await pair(
    site,
    async raw => {
      const u = new URL(raw)
      assert.equal(u.origin, site)
      const q = Object.fromEntries(u.searchParams)
      const result = await call(
        '/desktop/authorize',
        {
          expected_user_id: user.id,
          group_id: group.id,
          ...(extra.length ? { wallet_ids: extra.map(g => g.id) } : {}),
          redirect_uri: q.redirect_uri,
          code_challenge: q.code_challenge,
          code_challenge_method: 'S256'
        },
        userToken
      )
      assert.ok(result.code)
      const url = new URL(q.redirect_uri)
      url.search = new URLSearchParams({ state: q.state, code: result.code })
      const r = await fetch(url)
      assert.ok(r.ok)
    },
    () => {},
    AbortSignal.timeout(25000),
    device
  )
  secrets.push(s.access, s.refresh)
  return new Connection(site, s, async () => {}, device)
}
