// Deterministic protocol peers. No model, downloaded weights or remote service.
// Echo only the minimum required facts about the synthetic test messages.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
export const report = '# AG result\n\nOrchid and iris total 43.\n'
export const aliases = { openai: 'gpt-ag-fixture', anthropic: 'claude-ag-fixture' }

function respond(provider, body, index, requests, group, efforts) {
  if (efforts) {
    assert.ok(efforts.includes(body.model))
    assert.equal(body.model.startsWith('claude-'), provider === 'anthropic')
  } else assert.equal(body.model, aliases[provider])
  const tools = (body.tools || []).map(t => t.function?.name ?? t.name)
  const text = JSON.stringify(body.messages)
  const results = JSON.stringify(
    body.messages.filter(
      m => m.role === 'tool' || (Array.isArray(m.content) && m.content.some(c => c.type === 'tool_result'))
    )
  )
  const csv = results.includes('orchid,17') && results.includes('iris,26')
  const read = text.includes('ReadBlock')
  const write = text.includes('WriteBlock')
  const last = JSON.stringify(body.messages.at(-1))
  const follow = text.includes('SummaryBlock')
  const priorRead = text.includes('ReadOkay43')
  const priorWrite = text.includes('FileOkay43')
  const completed = /tool_result|"role":"tool"/.test(last)
  let content = 'AG counts',
    tool = null
  const diagram = text.includes('NetworkRoundAG')
  const leaf = !diagram && text.includes('NetworkChildAG-')
  // DSH can append a separate context reminder after the submitted text.
  // Validate only new user content since the most recent assistant reply.
  const outgoing = JSON.stringify(
    body.messages
      .slice(body.messages.findLastIndex(m => m.role === 'assistant') + 1)
      .filter(m => m.role === 'user')
  )
  if (tools.length && outgoing.includes('PassDigestAG')) {
    content =
      diagram &&
      text.includes('NetworkDelivered43') &&
      outgoing.includes('ResumedFromHarness43') &&
      !text.includes('ResumeFromDSHAG')
        ? 'ReviewedQuote43'
        : 'WrongReceiver'
  } else if (tools.length && outgoing.includes('ReturnDigestAG')) {
    content =
      text.includes('ResumeFromDSHAG') &&
      outgoing.includes('ReviewedQuote43') &&
      !text.includes('PassDigestAG')
        ? 'ReplyReturned43'
        : 'WrongReply'
  } else if (tools.length && outgoing.includes('DetachedFromPinAG')) {
    content =
      text.includes('QuestionToPinAG') && /Continued-(step|east|west)-43/.test(text)
        ? 'DetachedFollow43'
        : 'WrongFork'
  } else if (tools.length && outgoing.includes('QuestionToPinAG')) {
    const side = leaf ? (provider === 'openai' ? 'west' : 'east') : 'step'
    content = text.includes(side === 'step' ? 'Baseline43' : 'Observed-' + side + '-43')
      ? 'Continued-' + side + '-43'
      : 'LostHistory'
  } else if (tools.length && outgoing.includes('ResumeFromDSHAG')) {
    const prior =
      read && write && follow && priorRead && priorWrite && diagram && text.includes('NetworkDelivered43')
    content =
      prior &&
      !csv &&
      !text.includes('orchid,17') &&
      !text.includes('iris,26') &&
      !text.includes('tool_result') &&
      !text.includes('"role":"tool"')
        ? 'ResumedFromHarness43'
        : 'WrongContext'
  } else if (tools.length && leaf) {
    const side = provider === 'openai' ? 'west' : 'east'
    assert.ok(text.includes('NetworkChildAG-' + side))
    if (completed) content = 'Observed-' + side + '-43'
    else if (tools.includes('write'))
      tool = { name: 'write', args: { file_path: side + '.txt', content: 'Verified ' + side + ' 43\n' } }
    else content = 'WriteUnavailable'
  } else if (tools.length && diagram) {
    if (provider === 'anthropic') content = 'Baseline43'
    else if (!text.includes('Baseline43')) content = 'MissingPredecessor'
    else if (text.includes('Observed-east-43') && text.includes('Observed-west-43'))
      content = 'NetworkDelivered43'
    else if (requests.some(r => r.step === 'subagent')) content = 'WaitingForBranches'
    else {
      assert.ok(Number.isSafeInteger(group) && group > 0 && tools.includes('subagent'))
      const delegate = (side, model) => ({
        name: 'subagent',
        args: {
          provider: 'ag-' + group,
          model,
          name: 'ledger-' + side,
          description: '独立核验 ' + side,
          prompt: 'NetworkChildAG-' + side + ' · 请在 ' + side + '.txt 记录总数。'
        }
      })
      tool = { ...delegate('west', aliases.openai), parallel: delegate('east', aliases.anthropic) }
    }
  } else if (tools.length && follow) content = priorRead && priorWrite ? 'SummaryOkay43' : 'MissingContext'
  else if (tools.length && write) {
    if (!priorRead || !tools.includes('write')) content = 'MissingRead'
    else if (completed) content = 'FileOkay43'
    else tool = { name: 'write', args: { file_path: 'result.md', content: report } }
  } else if (tools.length && read) {
    if (!tools.includes('read')) content = 'ReadUnavailable'
    else if (csv) content = 'ReadOkay43'
    else if (completed) content = 'FileNotObserved'
    else tool = { name: 'read', args: { file_path: 'counts.csv' } }
  }
  const record = {
    index,
    provider,
    model: body.model,
    ...(efforts
      ? {
          effort: body.output_config?.effort ?? body.reasoning_effort ?? body.reasoning?.effort ?? null,
          thinking: body.thinking?.type ?? null,
          budget: body.thinking?.budget_tokens ?? null,
          maxTokens: body.max_completion_tokens ?? body.max_tokens ?? null
        }
      : {}),
    stream: !!body.stream,
    tools: tools.length,
    step: tool?.name ?? content,
    ...(leaf ? { leaf: true } : diagram ? { diagram: true } : {}),
    csv,
    priorRead,
    priorWrite,
    input: 101 + index,
    output: 11 + index
  }
  requests.push(record)
  if (!efforts) console.log('Loopback', record.index, provider, record.step, record.tools, record.stream)
  return { r: record, tool, content }
}
function openai(res, { r, tool, content }) {
  const id = 'chatcmpl-test' + r.index
  const base = { id, created: Math.floor(Date.now() / 1000), model: r.model }
  const usage = { prompt_tokens: r.input, completion_tokens: r.output, total_tokens: r.input + r.output }
  const v = tool
    ? {
        tool_calls: [tool, tool.parallel].filter(Boolean).map((t, i) => ({
          id: 'call_' + r.index + '_' + i,
          type: 'function',
          function: { name: t.name, arguments: JSON.stringify(t.args) }
        }))
      }
    : { content }
  const finish_reason = tool ? 'tool_calls' : 'stop'
  if (!r.stream) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        usage,
        choices: [{ index: 0, message: { role: 'assistant', ...v }, finish_reason }]
      })
    )
  }
  res.setHeader('Content-Type', 'text/event-stream')
  const frame = partial =>
    res.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', ...partial }) + '\n\n')
  const chunk = (delta, finish_reason = null) => frame({ choices: [{ index: 0, delta, finish_reason }] })
  chunk({ role: 'assistant', content: '' })
  if (tool) v.tool_calls.forEach((v, index) => (v.index = index))
  chunk(v)
  chunk({}, finish_reason)
  frame({ choices: [], usage })
  res.end('data: [DONE]\n\n')
}
function anthropic(res, { r, tool, content }) {
  const block = tool
    ? { type: 'tool_use', id: 'toolu_test' + r.index, name: tool.name, input: {} }
    : { type: 'text', text: '' }
  const delta = tool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.args) }
    : { type: 'text_delta', text: content }
  const message = {
    id: 'msg_test' + r.index,
    type: 'message',
    role: 'assistant',
    model: r.model,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: r.input, output_tokens: 0 }
  }
  const stop_reason = tool ? 'tool_use' : 'end_turn'
  if (!r.stream) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(
      JSON.stringify({
        ...message,
        content: [tool ? { ...block, input: tool.args } : { type: 'text', text: content }],
        stop_reason,
        usage: { input_tokens: r.input, output_tokens: r.output }
      })
    )
  }
  res.setHeader('Content-Type', 'text/event-stream')
  const event = (type, data = {}) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  event('message_start', { message })
  event('content_block_start', { index: 0, content_block: block })
  event('content_block_delta', { index: 0, delta })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: r.output } })
  event('message_stop')
  res.end()
}
export async function launchPeers({
  modelPort,
  secondPort,
  privateKey,
  efforts = false,
  images = false,
  historyCheck = false
}) {
  assert.equal(privateKey.length, 64)
  let group
  const requests = [],
    servers = [],
    errors = []
  async function close() {
    await Promise.all(
      servers.map(
        s =>
          new Promise(done => {
            s.close(() => done())
            s.closeAllConnections()
          })
      )
    )
  }
  try {
    for (const [port, provider, path] of [
      [modelPort, 'openai', '/v1/chat/completions'],
      [secondPort, 'anthropic', '/v1/messages']
    ]) {
      const server = createServer(async (req, res) => {
        let stage = 'endpoint'
        try {
          const image = images && provider === 'openai' && req.url === '/v1/images/generations'
          assert.ok(
            req.socket.remoteAddress === '127.0.0.1' &&
              req.method === 'POST' &&
              (image || req.url.split('?')[0] === path)
          )
          stage = 'authorization'
          assert.ok(
            req.headers.authorization === 'Bearer ' + privateKey || req.headers['x-api-key'] === privateKey
          )
          stage = 'body'
          const chunks = []
          let size = 0
          for await (const c of req) {
            size += c.length
            assert.ok(size <= 8 * 1024 * 1024)
            chunks.push(c)
          }
          const body = JSON.parse(Buffer.concat(chunks))
          if (image) {
            stage = 'still'
            assert.equal(requests.length < 2, true)
            assert.equal(body.model, 'gpt-image-2')
            assert.equal(body.prompt, 'Workshop poster')
            assert.equal(body.n, 1)
            assert.equal(body.size, '1024x1024')
            assert.ok(!body.stream && !body.image)
            const bytes = await images()
            const item = { provider, model: body.model, n: body.n }
            requests.push(item)
            res.setHeader('Content-Type', 'application/json')
            return res.end(
              JSON.stringify({
                created: Math.floor(Date.now() / 1000),
                data: [{ b64_json: bytes }],
                usage: {
                  input_tokens: 10,
                  output_tokens: 100,
                  total_tokens: 110,
                  input_tokens_details: { text_tokens: 10, image_tokens: 0 }
                }
              })
            )
          }
          assert.ok(!images)
          assert.ok(
            Array.isArray(body.messages) &&
              body.messages.length &&
              requests.length < (efforts ? 1024 : historyCheck ? 28 : 24)
          )
          stage = 'contract'
          const result = respond(provider, body, requests.length + 1, requests, group, efforts)
          if (result.r.leaf && result.r.step === 'write') {
            result.r.overlap = requests.some(r => r.inFlight && r.leaf && r.model !== result.r.model)
            result.r.inFlight = true
            await delay(provider === 'anthropic' ? 1700 : 1450)
            delete result.r.inFlight
          }
          ;(provider === 'openai' ? openai : anthropic)(res, result)
        } catch {
          errors.push({ stage, provider })
          console.error('Loopback rejected', provider, stage)
          res.writeHead(400).end()
        }
      })
      servers.push(server)
      server.listen(port, '127.0.0.1')
      await once(server, 'listening')
    }
    return {
      requests,
      errors,
      close,
      setGroup(id) {
        assert.ok(!group && Number.isSafeInteger(id) && id > 0)
        group = id
      }
    }
  } catch (e) {
    await close()
    throw e
  }
}
