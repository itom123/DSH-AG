import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const comparator = readFileSync(new URL('../scripts/compare-releases.py', import.meta.url), 'utf8')
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fileHash = (url: URL) => createHash('sha256').update(readFileSync(url)).digest('hex')

test('native evidence and both release formats cover every copied adapter exactly once', async () => {
  const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const runtime = new URL('../runtime/', import.meta.url)
  // The two generated files may be absent before the first build.
  const copied = new Set([
    ...readdirSync(runtime).filter(name => name.endsWith('.mjs')),
    ...readdirSync(new URL('ag-ui/', runtime)).map(name => 'ag-ui/' + name),
    'desktop-host.mjs',
    'ag-ui/client.js'
  ])
  copied.delete('ag-ui/orchestra.mjs')
  const expected = [...copied].sort()
  assert.equal(expected.length, 35)
  assert.deepEqual([...compiled].sort(), expected)

  const compared = [...comparator.matchAll(/"runtime\/((?:ag-ui\/)?[a-z0-9-]+\.(?:mjs|js|json|d\.mts))"/g)]
  assert.deepEqual(compared.map(match => match[1]).sort(), expected)
  const copiedHashes = expected
    .filter(name => !['desktop-host.mjs', 'ag-ui/client.js'].includes(name))
    .map(name => [name, fileHash(new URL(name, runtime))])
  assert.ok(comparator.includes('rows_hash(copied) == "' + sha(copiedHashes) + '"'))
})

test('release evidence rejects a missing or un-inventoried runtime adapter', async () => {
  const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const runtime = new URL('../runtime/', import.meta.url)
  const inventory = [
    ...readdirSync(runtime).filter(name => name.endsWith('.mjs')),
    ...readdirSync(new URL('ag-ui/', runtime)).map(name => 'ag-ui/' + name),
    'desktop-host.mjs',
    'ag-ui/client.js'
  ]
    .filter(name => name !== 'ag-ui/orchestra.mjs')
    .sort()
  assert.throws(
    () =>
      assert.deepEqual(
        [...compiled].sort(),
        inventory.filter(name => name !== 'ag-ui/gateway.mjs')
      ),
    /deep-equal/
  )
  assert.throws(() => assert.deepEqual([...compiled, 'ag-ui/orchestra.mjs'].sort(), inventory), /deep-equal/)
})

test('the source receipts cover the native changes, fork guide and texture build stamp', async () => {
  const { reviewedSources } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const root = new URL('../', import.meta.url)
  const rows = [...reviewedSources].sort().map(name => [name, fileHash(new URL(name, root))])
  assert.equal(rows.length, 5)
  assert.ok(comparator.includes('rows_hash(sorted(sources.items())) == "' + sha(rows) + '"'))
  const pin = JSON.parse(readFileSync(new URL('scripts/dsh-sources.json', root), 'utf8'))
  const stamp = sha({ ref: pin.ref, source: sha(pin.files) })
  assert.ok(comparator.includes('native_source = "' + stamp + '"'))
})

type Mod = { path: string; group: string; presentation?: boolean; stockSha?: string; agSha?: string }

test('Host and presentation receipts bind distinct ordered paths and both sides of each edit', async () => {
  const { defaultPolicy } = await import(new URL('../scripts/parity/policy.mjs', import.meta.url).href)
  const { featurePaths } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  for (const target of ['win32-x64', 'darwin-arm64']) {
    const p = defaultPolicy(target)
    const mods: Mod[] = p.mods
    const paths: string[] = featurePaths(p)
    assert.equal(paths.length, 111)
    assert.equal(new Set(paths).size, paths.length)
    const clients = mods.filter(m => m.presentation)
    assert.equal(clients.length, 19)
    assert.ok(clients.every(m => m.group === 'client' && m.path.endsWith('/lib/client.js')))
    assert.equal(clients.at(-1)?.path, '@deepseek-ai/dsh-client-ui-settings-general/lib/client.js')
    const hosts = [mods[19], mods[20], mods[22]]
    assert.deepEqual(
      hosts.map(m => m.path),
      ['dsh-mcp-client', 'dsh-session-auto-resume', 'dsh-experimental-speech-to-text'].map(
        name => '@deepseek-ai/' + name + '/lib/index.js'
      )
    )
    const receipts = [
      ['UI', clients],
      ['Host', hosts]
    ] as const
    for (const [label, rows] of receipts) {
      const triples = rows.map(m => [m.path.split('/')[1], m.stockSha, m.agSha])
      assert.ok(comparator.includes('rows_hash(rows) == "' + sha(triples) + '", "' + label + ' receipts"'))
    }
    // The independent directory transform has its own stock receipt.
    const directory = mods[21]
    assert.equal(directory.path, '@deepseek-ai/dsh-api-session-controller/lib/index.js')
    assert.ok(comparator.includes('"sourceSHA256": "' + directory.stockSha + '"'))
    assert.ok(comparator.includes('win["build"]["projectDirectoryPatch"]'))
    const unchanged = p.runtimeInputs.stockInputs as { path: string; sha: string }[]
    assert.ok(!unchanged.some(m => m.path === directory.path))
    const engine = unchanged.slice(0, 8).map(m => [m.path, m.sha])
    assert.ok(comparator.includes('"' + sha(engine) + '", "engine inputs"'))
    for (const m of [...hosts, directory]) {
      assert.ok(!m.presentation && m.group === 'host')
      const expected = 'prefix + "' + m.path.split('/')[1] + '/lib/index.js": "' + m.agSha + '"'
      assert.ok(comparator.includes(expected))
    }
    for (const changed of [
      mods.filter(m => m !== hosts[2]),
      mods.filter(m => m !== directory),
      mods.with(18, { ...clients[18], presentation: false }),
      mods.filter(m => m !== clients[17]),
      mods.with(17, clients[16]),
      mods.with(19, clients[18]),
      mods.with(17, { ...clients[17], presentation: false }),
      mods.with(19, { ...clients[19], presentation: false }),
      mods.with(19, hosts[2]).with(22, hosts[0]),
      mods.with(20, { ...hosts[2], group: 'client' }),
      mods.with(20, { ...hosts[2], presentation: true })
    ])
      assert.throws(() => featurePaths({ ...p, mods: changed }), /inventory|package text/i)
  }
})

// Frozen in the order of the comparator's 22 sorted platform-specific speech
// resources. Their package text is checked semantically. Their individual
// byte hashes come from the reviewed stock projection on each platform.
const voiceResources = [
  [
    'a26d379ec4d88483efe322b1fb081d563c5628c902f0834f8bf0bd837293a4bf',
    'a26d379ec4d88483efe322b1fb081d563c5628c902f0834f8bf0bd837293a4bf'
  ],
  [
    '0f5e2b811fc351c82ece2e8f9dbead174a289c01d3b7ee9e00deb2e1b3f8ac94',
    '0f5e2b811fc351c82ece2e8f9dbead174a289c01d3b7ee9e00deb2e1b3f8ac94'
  ],
  [
    '72486a6ce3f675031ec172e883890303030ca4bbee2369d04d589cdbe3d331b7',
    '72486a6ce3f675031ec172e883890303030ca4bbee2369d04d589cdbe3d331b7'
  ],
  [
    '14b4e4b0929f2431b4b433912ce87d680f1c0c91e7599b9436858c2ad3376a5c',
    '14b4e4b0929f2431b4b433912ce87d680f1c0c91e7599b9436858c2ad3376a5c'
  ],
  [
    'd4567c643ff11f7557e85d27232281865b664dfa198b1f06df22da6366fca906',
    'd4567c643ff11f7557e85d27232281865b664dfa198b1f06df22da6366fca906'
  ],
  [
    '40f23f407bdf9c98c5bf4d7f4dc3da190fb02fb65f4ed87ef95245491f865f84',
    '40f23f407bdf9c98c5bf4d7f4dc3da190fb02fb65f4ed87ef95245491f865f84'
  ],
  [
    'f67341e1190a74a97f01d557b32e7e6aaea9f2b46314c705e0852cf11e7d7d97',
    'f67341e1190a74a97f01d557b32e7e6aaea9f2b46314c705e0852cf11e7d7d97'
  ],
  [
    '2196e510100de584a905d30771fff81258137637c91e9dd5c0fd8d94d6176325',
    '2196e510100de584a905d30771fff81258137637c91e9dd5c0fd8d94d6176325'
  ],
  [
    'c2ce6de8c763dbeaf1f12d3adc1539bd0440d6cf480efac8638025ad9471ce5d',
    'c2ce6de8c763dbeaf1f12d3adc1539bd0440d6cf480efac8638025ad9471ce5d'
  ],
  [
    'ef34b9bd96242eb9593ed27bc3a12ea2ab1ea11e5ae24aff3871fe7c8b336c99',
    'ef34b9bd96242eb9593ed27bc3a12ea2ab1ea11e5ae24aff3871fe7c8b336c99'
  ],
  [
    '87c47c84a913acd73d3aa6b36b851d9a2642192a7c6837ac0e38cc33d7117392',
    '87c47c84a913acd73d3aa6b36b851d9a2642192a7c6837ac0e38cc33d7117392'
  ],
  [
    '37594593839ecb5ac296778261b3b520df231a58b6f9a96084cd771ff8e86fac',
    '472ff39e33d722c46f1142a7e4e5d7b5f8f56090a01b37660a6abb4133c77378'
  ],
  [
    'ed38997557806ef6aa38cd56fb6d109b2a945d88eb63beab04a292f71c4f1f82',
    '2f883013c742dd13acaf0e16235617a518fab68ad723db6fc07d46da1d79a5f7'
  ],
  [
    '9e9a8bc2e69ed992c9b6343cc6380e54de38b650a0b9bac010699b04eef681f4',
    '4dfd2b524e700c0921bca89f34da0dbb43df3a019171c3b04b37170396e1f00f'
  ],
  [
    '19eeaf4212081a35f049ee327ec6be3bbed920a0d01069f61137aa5b1a279a7e',
    'e36d5798f9c69e46e85eea5e8e5f40682266cfbf8c6919b1461cac1abe73e421'
  ],
  [
    '981b7bd43e63896c0dc1a9436a658fb210d798afd84de04effc81fa172317146',
    'ae9425c9cb5260b5c2a28e3b0fc5f64fa496cb8003ca79252aee46e99a520d3c'
  ],
  [
    '1adceeb4f2abd4a25117af8f7344023a9004f12920b89e6e73ae750dee9eb0c7',
    '87e2166b5948406b4732b0db6b7e165a36e32c71790bad0ae69c809314b90ff7'
  ],
  [
    '63692ea5dcbb3199c283708c2d1b37c223f39095182f81c4b6df984d6678c03b',
    '8aaa8e8491cba13cf9ef6ac54a1d5a14047701a567557305d750ec5a6bbf062c'
  ],
  [
    '999a3c3cfd5225633e42347346757e802301c985771363eacdb6525e7c0db5d5',
    '35fe384c92c36066486b04ac0566f3e5563da30d1e3260ad0ae8685c837f4a76'
  ],
  [
    '390f2bb4aa730b9d9b0d38634b608ad6c2430965a8a13e9f8f5755a5d835c292',
    'e8598507946ae0f045154858db3aa83eac7696d12697f8e58ded9cc29c3f7840'
  ],
  [
    '0dbf2804221062d3f99b30dd0a80b3b597fb8b42c50b3404bc9c3569f86003da',
    '6511e7e1a0a82a88859dd4619da691c57fab1ebe2fa19c79baa741f4f01d45b3'
  ],
  [
    '90f76b8b13c71c9ce6d9a0a9b0f4ccf9ba31da404fc416a5994b1c3190e1e713',
    '5f3727cefe70f50ff47534fc6f7f1081ff192a354ed815ba80bab51413353d20'
  ]
] as const

test('both package totals include every changed client and all platform resources', async () => {
  const { defaultPolicy } = await import(new URL('../scripts/parity/policy.mjs', import.meta.url).href)
  const { packageText } = await import(new URL('../scripts/parity/runtime-inputs.mjs', import.meta.url).href)
  const totals = [
    ...comparator.matchAll(/rows_hash\(packages\) == "([a-f0-9]{64})", "(?:macOS )?package features"/g)
  ]
  assert.equal(totals.length, 2)
  const old = [
    [
      '443a72bde6ec9eb385cbc811a30f15730a9266be6d205d3a122c1c3cfd0c5fff',
      '9891491d9a9fc7dce50eded275d3ee6d2e63af020bef673d6c8f7e938308e4a0'
    ],
    [
      '3caf15073d27a4d0da8444bc0187250f3cc7311038a96fcc79ae4b38dbaca3a0',
      '6526d33d81a200afe9e94542fe561e117607cbf459c4ed5b843259d9ad592a5f'
    ]
  ]
  for (const [i, target] of ['win32-x64', 'darwin-arm64'].entries()) {
    const p = defaultPolicy(target)
    const staged: Mod[] = packageText(p)
    const speech = staged
      .filter(m => m.group === 'voice')
      .map(m => m.path)
      .sort()
    assert.equal(speech.length, voiceResources.length)
    const spoken = speech.map((name, j) => [name, voiceResources[j][i]])
    assert.ok(
      comparator.includes('== "' + sha(spoken) + '", "' + (i ? 'macOS' : 'Windows') + ' voice resources"')
    )
    const entries = staged.map(m => [
      m.path,
      m.group === 'voice' ? spoken[speech.indexOf(m.path)][1] : m.agSha
    ])
    for (const { path, sha: hash } of p.runtimeInputs.stockInputs) entries.push([path, hash])
    const rows = entries.map(([path, hash]) => ['node_modules/' + path, hash])
    rows.sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))
    assert.equal(rows.length, 106)
    assert.equal(new Set(rows.map(([key]) => key)).size, rows.length)
    const expected = totals[i][1]
    assert.equal(sha(rows), expected)
    for (const stale of old[i]) assert.notEqual(expected, stale)
    for (const [j, [name, value]] of rows.entries()) {
      assert.match(value!, /^[a-f0-9]{64}$/)
      const changed = (value![0] === '0' ? '1' : '0') + value!.slice(1)
      assert.notEqual(sha(rows.with(j, [name, changed])), expected, name)
    }
  }
})
