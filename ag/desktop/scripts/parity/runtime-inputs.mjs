// Shared static checks for the package verifiers and the isolated browser stage.
// The independent, full stock-to-package audit is still required on each builder.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { checkSourceInputs, defaultPolicy, functionBody, maskCode, missingCodeSites, sha256, TARGETS, verifyMods } from './dsh-parity.mjs'

const target = process.platform + '-' + process.arch
export const policy = defaultPolicy(target)
export const packageText = p => p.mods.filter(m => ['client', 'host', 'voice', 'description', 'guide'].includes(m.group))
const read = (dir, file) => readFileSync(join(dir, file))

export function reviewedStamp(fingerprint, scripts, platform = target) {
  const inputs = policy.engineStamp.files.map(file => scripts(file).toString('utf8'))
  return sha256(fingerprint + inputs.join('\n') + '\n' + platform)
}

// Both builders pass the actual ASAR header, manifest and bytes, never an
// edition inferred from a filename or a missing personal capability.
export function verifyManagedBuild(entry, extract, desktop, header) {
  const { version } = JSON.parse(read(desktop, 'package.json'))
  assert.deepEqual(entry, {
    name: 'ag-desktop-managed', productName: 'AG Desktop Managed', displayName: 'AG_>',
    version, main: 'main/index.mjs', type: 'module'
  }, 'Unexpected managed application identity')
  const { files } = JSON.parse(header)
  assert.deepEqual(Object.keys(files).sort(), ['main', 'package.json', 'ui'])
  assert.ok(!files['package.json'].link && !files['package.json'].unpacked)
  const build = join(desktop, 'dist/managed')
  const check = (folder, node) => {
    const directory = join(build, folder)
    assert.equal(realpathSync(directory), directory)
    assert.ok(!node.link && !node.unpacked)
    const expected = folder === 'main'
      ? ['ag-dark.png', 'ag.png', 'decision.cjs', 'harness.cjs', 'index.mjs', 'preload.cjs']
      : readdirSync(directory).sort()
    assert.deepEqual(Object.keys(node.files).sort(), expected, 'Unexpected managed files in ' + folder)
    for (const name of expected) {
      const item = node.files[name]
      const path = folder + '/' + name
      if (item.files) check(path, item)
      else {
        assert.ok(!item.link && !item.unpacked, path)
        assert.equal(realpathSync(join(build, path)), join(build, path))
        assert.equal(sha256(extract(path)), sha256(read(build, path)), path)
      }
    }
  }
  check('main', files.main)
  check('ui', files.ui)
  const html = extract('ui/index.html').toString('utf8')
  assert.deepEqual(html.match(/<meta\b[^>]*\bag-edition\b[^>]*>/gi), ['<meta name="ag-edition" content="managed">'])
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\.\/assets\/([\w.-]+\.js)"/gi)]
  assert.equal(scripts.length, 1, 'Expected one managed renderer entry')
  const script = scripts[0][1]
  assert.ok(Object.hasOwn(files.ui.files.assets.files, script))
  const client = extract('ui/assets/' + script).toString('utf8')
  assert.match(client, /\bwindow\.employee\b/)
  assert.match(client, /\bwindow\.employeeLanguage\.watch\(/)
  assert.doesNotMatch(client, /\bwindow\.ag\b/)
}

// Graph retirement is separate from native DSH subagents, session history and
// Mermaid graph rendering. Those remain legitimate package inputs.
export function verifyGraphRetirement(main, harness) {
  main = main.toString('utf8')
  harness = harness.toString('utf8')
  for (const marker of ['ag:execute', 'ag:stage', 'ag:combine', 'ag:progress', 'ag:waiting', 'ag:context'])
    assert.ok(!main.includes(marker), 'Retired Graph dispatch in main: ' + marker)
  for (const marker of [
    'request("save",', 'request("trace",', 'request("session",', 'request("stop",',
    'request("template",', 'request("removeTemplate",', 'request("setRoutes",', 'request("memory",',
    'listen("ag:run",'
  ]) assert.ok(!harness.includes(marker), 'Retired AG Graph bridge: ' + marker)
}

export function verifyGraphRuntime(host, gateway, client) {
  host = host.toString('utf8')
  gateway = gateway.toString('utf8')
  client = client.toString('utf8')
  assert.ok(host.includes("from './ag-ui/gateway.mjs'"), 'Missing native AG gateway registration')
  assert.ok(!host.includes('orchestra'), 'Retired Graph startup registration')
  for (const marker of ['ag:execute', 'ag:stage', 'ag:combine', 'ag:context', 'ag-orchestra', 'commands.register'])
    assert.ok(!gateway.includes(marker), 'Retired Graph runtime: ' + marker)
  for (const marker of ['ag-director', 'ag-steps', '指挥画布', '指挥图', 'CommandCanvas', 'RunNetwork'])
    assert.ok(!client.includes(marker), 'Retired Graph UI: ' + marker)
}

// Both editions bundle the main usage channel and the creation-bound Host shutdown path.
// esbuild minifies syntax here, not identifiers. A build setting change needs a fresh review.
export function verifyReviewBridge(main, harness, employee = false, preload) {
  assert.equal(typeof employee, 'boolean')
  verifyGraphRetirement(main, harness)
  // ASAR callers pass Buffers. Source markers below are text, never executable.
  main = main.toString('utf8')
  harness = harness.toString('utf8')
  assert.equal(main.includes('employee:input'), employee, 'Mismatched desktop entry')
  assert.ok(main.includes('ag:review-usage'), 'Missing main review usage channel')
  for (const marker of [
    'watchChild', 'watchHost', 'host?.stop()', '"stopped"', 'reserveHostProfile',
    'shutdownFailed', 'streamGrace', 'onStopFailure', 'claimsShortcut',
    'getBuiltinModule("node:sqlite")', '.host-main-v1', 'profileLocked',
    'wc.send("ag:workbench-load", load.current)', 'wc.ipc.on("ag:workbench-mounted",',
    'event.senderFrame !== wc.mainFrame', 'main(event.senderFrame.url) && main(wc.getURL()) && load.mounted(document)',
    'this.#closed || !this.#timer || this.#document !== document', 'load.initial.then('
  ])
    assert.ok(main.includes(marker), 'Missing main bundle marker ' + marker)

  // A loaded document alone cannot acknowledge its own generation. Match
  // the live sites in both editions, ignoring comments and string decoys.
  assert.deepEqual(missingCodeSites(harness, [
    'workbenchMounted: () => { mounted = !0, acknowledge(); }',
    '.ipcRenderer.once("ag:workbench-load", (_event, generation) => { boot = generation, acknowledge(); })',
    'mounted && boot !== void 0 && (',
    '.ipcRenderer.send("ag:workbench-mounted", boot), boot = void 0'
  ]), [], 'Missing workbench acknowledgement')

  // The watch owns both the early-frame guard and the single stop request.
  // A detached stopHost name, a transport callback or a late listener cannot stand in for it.
  // esbuild may rename the parameter after integrating another child binding.
  // Resolve the declaration, then bind every checked site to that parameter.
  const parameter = main.match(/function watchHost\(([A-Za-z_$][\w$]*)\)\s*\{/)?.[1]
  assert.ok(parameter, 'Missing watchHost parameter')
  const watch = functionBody(main, 'watchHost') ?? ''
  const stop = functionBody(watch, 'stop') ?? ''
  assert.deepEqual(missingCodeSites(watch, [
    `watchChild(${parameter})`, '!requested || stopped || !lifetime.live()', 'lifetime.fail()',
    'lifetime.retire()', 'lifetime.done.then(', 'clean && sent && stopped', '{ lifetime, stop }',
    `${parameter}.on("message", receive)`, `${parameter}.off("message", receive)`, '"stopped"'
  ]), [], 'Missing watchHost operations')
  const code = maskCode(watch)
  const listen = code.indexOf(parameter + '.on(')
  assert.ok(listen >= 0 && listen < code.indexOf('function stop('), 'Host must listen before stop')
  const request = maskCode(stop)
  const send = request.indexOf('lifetime.send(')
  // Syntax minification may fold the early return into a short circuit and shorten constants.
  const before = request.slice(0, send)
  assert.ok(send >= 0 && /\brequested = (?:true|!0)\b/.test(before) &&
    /if \(requested\)\s*return done|\brequested \|\| \(requested = /.test(before) &&
    /lifetime\.arm\((?:12000|12e3)\)/.test(before) && /\bsent = (?:true|!0)\b/.test(request.slice(send)),
    'Missing creation-bound Host stop request')
  assert.deepEqual(missingCodeSites(stop, ['lifetime.send({ type: "stop" },']), [])

  if (employee) {
    assert.ok(preload, 'Missing managed shell preload')
    verifyEmployeeBindings(main, harness, preload.toString('utf8'))
    return
  }
  assert.ok(
    harness.includes('ag:review-usage') && harness.includes('onReviewUsage'),
    'Missing review usage listener'
  )
  for (const marker of [
    'onWorkerStopFailure', 'signingOut',
    'deliveryChoice', 'cancelDelivery', 'chooseRenewal', 'cancelRenewal', 'renewal?.attempt',
    'retryCancellation', '"forkSaved"', '"ag:fork-saved"',
    'cancelCleanup', 'cancelUnconfirmed', 'cancelPending', 'renewalCancellation'
  ])
    assert.ok(main.includes(marker), 'Missing main bundle marker ' + marker)

  // Bind the exposed methods to their operations. A name alone could be a non-callable value.
  assert.deepEqual(missingCodeSites(harness, [
    'onReviewUsage: (fn) => listen("ag:review-usage", fn)',
    'chooseRenewal: (ticket, decision) => request("chooseRenewal", { ticket, decision })',
    'cancelRenewal: (attempt) => request("cancelRenewal", { attempt })',
    'retryCancellation: () => request("retryCancellation")',
    'forkSaved: (id, command, through) => request("forkSaved", { id, command, through })'
  ]), [], 'Missing harness bindings')
}

// Inspect JavaScript as syntax only. The existing development compiler is
// loaded only for employee package verification. Never import the ASAR code.
// esbuild can emit multiple aliases of the same external Electron import.
function bundle(ts, path, source) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  assert.equal(file.parseDiagnostics.length, 0, 'Invalid JavaScript in ' + path)
  const esm = path.endsWith('.mjs')
  const electron = new Map()
  const fileURLs = new Set()
  const joins = new Set()
  const calls = []
  const constructors = new Set()
  const declarations = []
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      assert.ok(esm, 'Expected a CommonJS preload')
      const imports = node.importClause?.namedBindings
      if (node.moduleSpecifier.text === 'electron' && imports && ts.isNamedImports(imports)) {
        for (const spec of imports.elements)
          electron.set(spec.name.text, spec.propertyName?.text ?? spec.name.text)
      }
      if (node.moduleSpecifier.text === 'node:url' && imports && ts.isNamedImports(imports)) {
        for (const spec of imports.elements)
          if ((spec.propertyName?.text ?? spec.name.text) === 'pathToFileURL') fileURLs.add(spec.name.text)
      }
      if (node.moduleSpecifier.text === 'node:path' && imports && ts.isNamedImports(imports)) {
        for (const spec of imports.elements)
          if ((spec.propertyName?.text ?? spec.name.text) === 'join') joins.add(spec.name.text)
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      declarations.push(node)
      const value = node.initializer
      if (!esm && ts.isCallExpression(value) && ts.isIdentifier(value.expression) &&
          value.expression.text === 'require' && value.arguments.length === 1 &&
          ts.isStringLiteral(value.arguments[0]) && value.arguments[0].text === 'electron')
        electron.set(node.name.text, 'electron')
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) constructors.add(node.expression.text)
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(file)
  assert.ok(electron.size, 'Missing Electron bindings in ' + path)
  const one = (items, name) => {
    assert.equal(items.length, 1, 'Expected one ' + name + ' in ' + path)
    return items[0]
  }
  const scope = node => ts.findAncestor(node, parent => ts.isBlock(parent) || ts.isSourceFile(parent))
  const value = (name, use) => one(declarations.filter(node =>
    node.name.text === name && scope(node) === (use ? scope(use) : file)
  ), name).initializer
  const methods = (module, method) => calls.filter(({ expression }) => {
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== method) return false
    const owner = expression.expression
    return esm
      ? ts.isIdentifier(owner) && electron.get(owner.text) === module
      : ts.isPropertyAccessExpression(owner) && owner.name.text === module &&
          electron.get(owner.expression.text) === 'electron'
  })
  // Check the actual exposed objects, including spreads. Unknown keys,
  // accessors, computed names and duplicate keys cannot stand in for a method.
  const properties = (object, result = new Map()) => {
    if (ts.isIdentifier(object)) object = value(object.text, object)
    assert.ok(ts.isObjectLiteralExpression(object), 'Expected a literal bridge')
    for (const field of object.properties) {
      if (ts.isSpreadAssignment(field)) properties(field.expression, result)
      else {
        assert.ok(ts.isPropertyAssignment(field) || ts.isShorthandPropertyAssignment(field))
        const name = field.name.text
        assert.ok(name && !result.has(name), 'Unexpected or duplicate bridge field')
        const member = field.initializer ?? value(name, field)
        result.set(name, ts.isIdentifier(member) ? value(member.text, member) : member)
      }
    }
    return result
  }
  function exposed(names, guard) {
    const exports = methods('contextBridge', 'exposeInMainWorld')
    for (const call of exports) {
      assert.ok(ts.isStringLiteral(call.arguments[0]) && call.arguments.length === 2)
      const frame = ts.findAncestor(call, ts.isIfStatement)
      assert.ok(frame && !missingCodeSites(frame.expression.getText(), [guard]).length, 'Missing preload frame guard')
    }
    assert.deepEqual(exports.map(call => call.arguments[0].text).sort(), [...names].sort())
    assert.equal(calls.filter(call => call.expression.name?.text === 'exposeInMainWorld').length, exports.length)
    return name => properties(exports.find(call => call.arguments[0].text === name).arguments[1])
  }
  return { calls, constructors, fileURLs, joins, value, one, methods, exposed, properties }
}

function verifyEmployeeBindings(main, harness, preload) {
  const ts = createRequire(import.meta.url)('typescript')
  for (const text of [main, harness, preload])
    assert.doesNotMatch(text, /AG_REVIEW_ORIGIN|AG_SHIPPED|AG_QA_ELECTRON|process\.send\(|ag:action|ag:harness/)
  assert.ok(main.includes('https://api.getag.org') && main.includes('org.getag.desktop.managed') &&
    main.includes('AG Desktop Managed'), 'Missing production managed identity')
  const app = bundle(ts, 'index.mjs', main)
  const shell = bundle(ts, 'preload.cjs', preload)
  const host = bundle(ts, 'harness.cjs', harness)
  const sites = (text, required) => assert.deepEqual(missingCodeSites(text, required), [], 'Missing managed operations')
  const name = app.one(app.methods('app', 'setName'), 'app.setName').arguments[0]
  assert.equal(name.name?.text, 'internal')
  const identity = app.value(name.expression.text)
  assert.ok(ts.isCallExpression(identity) && identity.expression.text === 'desktopIdentity')
  assert.match(identity.getText(), /^desktopIdentity\((?:false|!1), (?:true|!0)\)$/)
  const handlers = app.methods('ipcMain', 'handle').filter(call => call.arguments[0]?.text === 'name')
  const handler = app.one(handlers, 'managed shell registration')
  // Match the source names or the exact esbuild bindings, never a suffix pattern.
  const registration = ts.findAncestor(handler, ts.isVariableDeclaration)
  assert.ok(registration?.name.text === 'handle' && ts.isArrowFunction(registration.initializer))
  const params = registration.initializer.parameters.map(p => p.getText())
  const [, count, run] = params
  assert.ok(params.length === 3 && params[0] === 'name' &&
    [count, run].every(name => /^[A-Za-z_$][\w$]*$/.test(name)) && count !== run,
    'Unexpected managed handler parameters')
  const callback = handler.arguments[1]
  assert.ok(ts.isArrowFunction(callback))
  assert.deepEqual(callback.parameters.map(p => p.getText()), ['e', '...args'])
  const pageURL = app.one(app.calls.filter(call => app.fileURLs.has(call.expression.text) &&
    call.pos >= handler.pos && call.end <= handler.end), 'sender URL')
  sites(callback.getText(), [
    'if (!live() || args.length !== ' + count + ' || wc !== e.sender || !e.senderFrame || ' +
    'e.senderFrame !== wc.mainFrame || e.senderFrame.url !== ' + pageURL.expression.text + '(page).href) throw Error("Denied")',
    'return await ' + run + '(...args)'
  ])
  for (const [channel, count, operations] of [
    ['read', 0, ['desktop.snapshot()']],
    ['language', 1, ['chooseLanguage(code)']],
    ['close-preference', 1, ['preferenceOnClose(value)']],
    ['input', 3, ['!acceptsInput(generation, op, value)', 'desktop.secret(generation, op, value)']],
    ['action', 3, ['!acceptsAction(generation, op, model)', 'desktop.action(generation, op, model)']]
  ]) {
    const call = app.one(app.calls.filter(c => c.expression.text === 'handle' &&
      c.arguments[0]?.text === 'employee:' + channel), 'employee:' + channel)
    assert.equal(app.value('handle', call), registration.initializer)
    assert.equal(call.arguments[1].text, String(count))
    sites(call.arguments[2].getText(), operations)
  }
  const allowed = ['language', 'profile', 'refreshModels', 'verifyModels', 'rememberModel', 'unsent']
  const operations = app.value('employeeOperations')
  assert.ok(ts.isNewExpression(operations) && operations.expression.text === 'Set')
  assert.deepEqual(operations.arguments[0].elements.map(item => item.text), allowed)
  const fields = app.value('employeeFields').properties
  assert.deepEqual(fields.map(item => item.name.text), allowed)
  for (const name of ['refreshModels', 'verifyModels'])
    assert.equal(fields.find(item => item.name.text === name).initializer.getText(), '[]')
  const preferences = fields.find(item => item.name.text === 'rememberModel').initializer
  assert.ok(ts.isArrayLiteralExpression(preferences) && preferences.elements.every(ts.isStringLiteral))
  assert.deepEqual(preferences.elements.map(item => item.text), ['group', 'model', 'sequence', 'effort', 'category', 'favourite'])
  for (const name of ['ManagedDesktop', 'EmployeeBench']) assert.ok(app.constructors.has(name), name)
  // Restrict matching to actual call expressions, not strings, comments or
  // function declarations in the bundled dependencies.
  const called = (target, site) => {
    const match = app.calls.find(call => {
      const key = call.expression
      return (ts.isIdentifier(key) || ts.isPropertyAccessExpression(key)) &&
        key.getText() === target && !missingCodeSites(call.getText(), [site]).length
    })
    assert.ok(match, 'Missing managed call ' + site)
    return match
  }
  for (const site of [
    'createManagedClient({', 'fileProtectedStore(safeStorage,', 'watchHost(proc)',
    'handle("ag:product", product.request)',
    'connection.handler(port, proof, signal, catalog.claim)',
    'desktop.dispose()'
  ]) called(site.split('(')[0], site)
  const publish = app.one(app.calls.filter(c => c.expression.getText() === 'wc.send' &&
    c.arguments[0]?.text === 'employee:update'), 'managed snapshot publication')
  const publishCallback = ts.findAncestor(publish, ts.isArrowFunction)
  assert.ok(publishCallback && publishCallback.parameters.length === 1 &&
    ts.isIdentifier(publishCallback.parameters[0].name) && publish.arguments.length === 2 &&
    publish.arguments[1].getText() === publishCallback.parameters[0].name.text &&
    ts.isPropertyAssignment(publishCallback.parent) && publishCallback.parent.name.getText() === 'publish',
    'Managed publication must send its own snapshot')
  sites(publishCallback.body.getText(), ['live()', publish.getText()])
  const reserve = app.one(app.calls.filter(c => c.expression.text === 'reserveHostProfile'), 'Host profile reservation')
  const open = ts.findAncestor(reserve, ts.isFunctionDeclaration)
  assert.equal(open?.name?.text, 'openNative')
  const directory = reserve.arguments[0].getText()
  assert.ok(directory === 'directory' || directory === 'directory2')
  sites(reserve.getText(), ['reserveHostProfile(' + directory + ')'])
  const path = app.value(directory, open.body.statements[0])
  assert.ok(ts.isCallExpression(path) && app.joins.has(path.expression.text))
  sites(path.getText(), ['c.directory, "harness", "employeeRoute" in connection ? "employee" : checksum('])
  const usage = called('this.#send', 'this.#send("ag:review-usage",')
  const usageBlock = ts.findAncestor(usage, ts.isBlock)
  // Source, stock-preload fixture and production esbuild bindings, respectively.
  const fieldsSent = usage.arguments[1].getText()
  const session = new Map([
    ['{ session, tokens }', 'session'],
    ['{ session: session3, tokens }', 'session3'],
    ['{ session: session4, tokens }', 'session4'],
    ['{ session: session5, tokens }', 'session5'],
    ['{ session: session6, tokens }', 'session6']
  ]).get(fieldsSent)
  assert.ok(session, 'Unexpected review usage binding')
  const [binding, guard] = usageBlock.statements
  assert.ok(ts.isVariableStatement(binding) && binding.declarationList.declarations.length === 1)
  assert.equal(binding.declarationList.declarations[0].getText(), fieldsSent + ' = data')
  const ref = app.one(app.calls.filter(c => c.expression.text === 'sessionRef' &&
    ts.findAncestor(c, ts.isBlock) === usageBlock), 'local review usage guard')
  assert.ok(ref.pos >= guard.pos && ref.end < usage.pos && usage.end <= guard.end)
  sites(ref.getText(), ['sessionRef(' + session + ')'])
  sites(usage.getText(), ['this.#send("ag:review-usage", ' + fieldsSent + ')'])
  const gate = called('employeeOperations.has', 'employeeOperations.has(operation)')
  const condition = ts.findAncestor(gate, ts.isIfStatement)
  const local = ts.findAncestor(condition, ts.isBlock)
  const declaration = local.statements[local.statements.indexOf(condition) - 1]
  assert.ok(ts.isVariableStatement(declaration) && declaration.declarationList.declarations.length === 1)
  const fieldSet = declaration.declarationList.declarations[0]
  const allowedBinding = fieldSet.name.getText()
  assert.ok(allowedBinding === 'fields' || allowedBinding === 'fields2', 'Unexpected operation fields binding')
  assert.equal(fieldSet.initializer?.getText(), 'employeeFields[operation]')
  sites(condition.expression.getText(), [
    '!employeeOperations.has(operation)', 'operation === "refreshModels" && args.length !== 0',
    'operation === "verifyModels" && args.length !== 0',
    '!' + allowedBinding + ' || args.length > 1', 'value !== void 0 && value !== arg',
    'Object.keys(arg).some((key) => !' + allowedBinding + '.includes(key))'
  ])

  // Both preloads are CJS. Validate capability names and their callable
  // bindings. Shared main still reports usage, only the personal page listens.
  const api = shell.exposed(['employee', 'employeeLanguage'], 'process.isMainFrame && location.protocol === "file:"')
  const product = host.exposed([
    'dshDesktop', '__AG_PRODUCT__', '__DSH_DIRECTORY_PICKER__', '__DSH_HOST_PATHS__', '__DSH_LOCALE__'
  ], 'process.isMainFrame && location.protocol === "http:" && location.hostname === "127.0.0.1"')
  const check = (members, required, data = []) => {
    assert.deepEqual([...members.keys()].sort(), [...Object.keys(required), ...data].sort())
    for (const [name, operations] of Object.entries(required)) {
      const method = members.get(name)
      assert.ok(ts.isArrowFunction(method), 'Invalid managed method ' + name)
      sites(method.getText(), operations)
    }
  }
  const ipc = (bridge, operation, channel, args) => {
    const call = bridge.one(bridge.methods('ipcRenderer', operation).filter(c =>
      ts.isStringLiteral(c.arguments[0]) && c.arguments[0].text === channel), channel)
    assert.deepEqual(call.arguments.slice(1).map(arg => arg.getText()), args)
    return call.getText()
  }
  const invoke = (channel, args) => ipc(shell, 'invoke', channel, args)
  assert.equal(shell.methods('ipcRenderer', 'invoke').length, 5)
  check(api('employee'), {
    read: [invoke('employee:read', [])],
    watch: ['on', 'off'].map(method => ipc(shell, method, 'employee:update', ['receive'])),
    action: ['acceptsAction(generation, op, model) ? ' +
      invoke('employee:action', ['generation', 'op', 'model']) + ' : Promise.reject(Error("Denied"))'],
    secret: ['acceptsInput(generation, op, value) ? ' +
      invoke('employee:input', ['generation', 'op', 'value']) + ' : Promise.reject(Error("Denied"))']
  })
  const language = api('employeeLanguage')
  assert.equal(language.get('mac').getText(), 'process.platform === "darwin"')
  check(language, {
    closePreference: ['value === void 0 || value === "ask" || value === "background" || value === "quit"', invoke('employee:close-preference', ['value']), 'Promise.reject(Error("Denied"))'],
    choose: [invoke('employee:language', ['value']), 'Promise.reject(Error("Denied"))'],
    watch: [shell.one(shell.methods('ipcRenderer', 'on').filter(c =>
      c.arguments[0].text === 'ag:language'), 'language listener').getText()]
  }, ['mac'])
  assert.ok(host.calls.some(c => c.expression.text === 'markWorkbenchPlatform' &&
    c.arguments.map(a => a.getText()).join() === 'document,window,process.platform'))
  const stock = host.methods('contextBridge', 'exposeInMainWorld').find(c => c.arguments[0].text === 'dshDesktop')
  assert.equal(stock.arguments[1].getText(), 'createProductApi()')
  const frame = ts.findAncestor(stock, ts.isIfStatement)
  for (const call of host.calls) {
    if (call.expression.text !== 'request' || call.pos < frame.pos || call.end > frame.end) continue
    const op = call.arguments[0]
    assert.ok(ts.isStringLiteral(op) && allowed.includes(op.text), 'Unexpected employee product operation')
    if (op.text === 'refreshModels' || op.text === 'verifyModels') assert.equal(call.arguments.length, 1)
    if (op.text === 'rememberModel') assert.deepEqual(call.arguments.slice(1).map(arg => arg.getText()), ['value'])
  }
  const shared = product('__AG_PRODUCT__')
  const accept = frame.thenStatement.statements.some(s => ts.isFunctionDeclaration(s) && s.name?.text === 'acceptProfile')
    ? 'acceptProfile' : 'acceptProfile2'
  if (accept === 'acceptProfile2') {
    const fn = host.value(accept, stock)
    assert.ok(ts.isFunctionExpression(fn))
    assert.deepEqual(fn.parameters.map(p => p.getText()), ['value', 'since = notifications'])
  }
  sites(host.value('request', stock).getText(), [
    accept + '(nested ?? reply?.result, start)', accept + '(profile, retry)'
  ])
  assert.match(shared.get('employee').getText(), /^(?:true|!0)$/)
  assert.equal(shared.get('platform').getText(), 'process.platform')
  const mounted = ipc(host, 'send', 'ag:workbench-mounted', ['boot'])
  sites(host.value('acknowledge', stock).getText(), [
    '() => { mounted && boot !== void 0 && (' + mounted + ', boot = void 0); }'
  ])
  const receive = host.one(host.methods('ipcRenderer', 'once').filter(c =>
    c.arguments[0]?.text === 'ag:workbench-load'), 'workbench generation')
  assert.equal(ts.findAncestor(receive, ts.isIfStatement), frame)
  sites(receive.getText(), ['(_event, generation) => { boot = generation, acknowledge(); }'])
  const windowCalls = host.methods('ipcRenderer', 'invoke').filter(c => c.arguments[0]?.text === 'ag:window-controls')
  assert.equal(windowCalls.length, 2)
  for (const [name, operation] of [['windowPreference', 'preference'], ['windowAction', 'action']]) {
    const fn = shared.get(name)
    assert.ok(ts.isArrowFunction(fn) && windowCalls.includes(fn.body))
    assert.deepEqual(fn.parameters.map(p => p.getText()), ['value'])
    assert.deepEqual(fn.body.arguments.map(a => a.getText()), ['"ag:window-controls"', JSON.stringify(operation), 'value'])
  }
  check(shared, {
    windowPreference: ['"ag:window-controls", "preference", value'],
    windowAction: ['"ag:window-controls", "action", value'],
    workbenchMounted: ['() => { mounted = !0, acknowledge(); }'],
    health: [ipc(host, 'send', 'ag:session-health', ['sample'])],
    language: ['request("language", { code })'], onLanguage: ['listen("ag:language", fn)'],
    profile: ['request("profile")'],
    refreshModels: ['(...args) => args.length ? Promise.reject(Error("Denied")) : request("refreshModels")'],
    verifyModels: ['(...args) => args.length ? Promise.reject(Error("Denied")) : request("verifyModels")'],
    rememberModel: ['(value) => request("rememberModel", value)'],
    unsent: ['unsentRequest(drafts, request, id, text)'],
    draftHolds: ['drafts.holds(ids)'], draftStatus: ['drafts.status(listener)'],
    draftSettled: ['drafts.settle()'], admissionSaved: ['drafts.save()'],
    onProfile: ['listen("ag:profile",', accept + '(data)']
  }, ['employee', 'platform', 'updates'])
  // Validate the actual nested bridge, including spreads and exact call arity.
  const updates = host.properties(shared.get('updates'))
  const updateOperations = ['read', 'check', 'consent', 'cancel']
  assert.deepEqual([...updates.keys()].sort(), [...updateOperations, 'watch'].sort())
  const invokes = host.methods('ipcRenderer', 'invoke').filter(c => c.arguments[0]?.text === 'ag:updates')
  assert.equal(invokes.length, updateOperations.length)
  for (const op of [...updateOperations, 'watch']) {
    const fn = updates.get(op)
    assert.ok(ts.isArrowFunction(fn) && ts.isCallExpression(fn.body))
    const parameters = op === 'consent' ? ['token'] : op === 'watch' ? ['fn'] : []
    assert.deepEqual(fn.parameters.map(p => p.getText()), parameters)
    const call = fn.body
    if (op === 'watch') {
      assert.ok(ts.isIdentifier(call.expression) && call.expression.text === 'listen')
      assert.deepEqual(call.arguments.map(a => a.getText()), ['"ag:updates-view"', 'fn'])
    } else {
      assert.ok(invokes.includes(call))
      assert.deepEqual(call.arguments.map(a => a.getText()), ['"ag:updates"', JSON.stringify(op), ...parameters])
    }
  }
  const requests = host.methods('ipcRenderer', 'invoke').filter(c => c.arguments[0]?.text === 'ag:product')
  assert.equal(requests.length, 3)
  assert.deepEqual(requests.slice(0, 2).map(c => c.arguments.slice(1).map(a => a.getText())),
    [['operation'], ['operation', 'arg']])
  assert.equal(requests[2].arguments[1].text, 'profile')
  assert.equal(requests[2].arguments.length, 3)
  assert.match(requests[2].arguments[2].getText(), /^\{ reconcile: (?:true|!0) \}$/)
  for (const text of [preload, harness])
    assert.doesNotMatch(text, /ag:review-usage|onReviewUsage|chooseRenewal|cancelRenewal|retryCancellation|forkSaved/)
}

export function verifyRuntimeInputs(
  runtime,
  desktop,
  official = join(desktop, '.tmp-runtime'),
  load = read,
  platform = target
) {
  assert.ok(TARGETS.includes(platform), 'Unsupported runtime target')
  assert.throws(() => load(runtime, 'ag-ui/orchestra.mjs'), { code: 'ENOENT' }, 'Retired Graph runtime asset')
  verifyGraphRuntime(load(runtime, 'host.mjs'), load(runtime, 'ag-ui/gateway.mjs'), load(runtime, 'ag-ui/client.js'))
  const p = platform === target ? policy : defaultPolicy(platform)
  const scripts = file => load(desktop, 'scripts/' + file)
  const manifests = ['package.json', 'pnpm-lock.yaml', '.npmrc']
  const manifestText = manifests.map(file => {
    const bytes = load(desktop, file)
    assert.equal(sha256(load(official, file)), sha256(bytes), 'Stale install manifest ' + file)
    return bytes.toString('utf8')
  })
  const fingerprint = sha256(manifestText.join('\n'))
  assert.equal(load(official, '.fingerprint').toString(), fingerprint, 'Stale install')
  assert.equal(
    load(runtime, 'engine-version').toString(),
    reviewedStamp(fingerprint, scripts, platform),
    'Stale engine stamp'
  )
  assert.deepEqual(checkSourceInputs(p, JSON.parse(manifestText[0]), scripts), [])
  const { top, ui, uiDir, styles } = p.adapters
  const adapters = [...top, ...ui.map(name => uiDir + '/' + name)]
    .filter(file => file !== 'ag-ui/orchestra.mjs')
  if (!adapters.includes('ag-ui/gateway.mjs')) adapters.push('ag-ui/gateway.mjs')
  for (const file of adapters) {
    const actual = load(runtime, file)
    const digest = sha256(actual)
    assert.equal(digest, sha256(load(desktop, 'runtime/' + file)), file)
    const pin = p.overlay.reviewedModules[file]
    if (pin) assert.equal(digest, pin, file)
    if (file === styles.client)
      for (const marker of p.runtimeInputs.clientMarkers)
        assert.ok(actual.includes(marker), 'Missing generated client marker ' + marker)
  }
  for (const input of p.runtimeInputs.stockInputs) {
    for (const dir of [official, runtime])
      assert.equal(sha256(load(dir, 'node_modules/' + input.path)), input.sha, input.id)
  }
  for (const m of p.mods) {
    if (m.group !== 'host' && m.group !== 'client') continue
    assert.equal(sha256(load(official, 'node_modules/' + m.path)), m.stockSha, m.id + ' upstream')
    assert.equal(sha256(load(runtime, 'node_modules/' + m.path)), m.agSha, m.id)
  }
  // Bundle resources, plugin descriptions and guides are separate from client receipts.
  // Check stock derivation as well as the reviewed output, even for a self-consistent stage.
  const mods = packageText(p).filter(m => m.group !== 'host' && m.group !== 'client')
  const resources = dir => {
    const bytes = new Map(mods.map(m => [m.path, load(dir, 'node_modules/' + m.path)]))
    return {
      has: file => bytes.has(file),
      sha: file => sha256(bytes.get(file)),
      text: file => bytes.get(file).toString('utf8'),
      json: file => JSON.parse(bytes.get(file).toString('utf8'))
    }
  }
  assert.deepEqual(verifyMods({ ...p, mods }, resources(runtime), resources(official)).findings, [])
}
