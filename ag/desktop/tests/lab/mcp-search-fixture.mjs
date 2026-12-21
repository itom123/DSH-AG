// Offline MCP server over stdio for the linked web_search tests. It opens no
// socket and contacts nothing: every answer is fixed text about reserved
// `.invalid` hosts. Each tools/call is appended to the log file named by the
// first argument, so a test can see exactly what reached the connector. An
// optional second file records the method of every request it receives.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.argv[2]
const trace = process.argv[3]
const tools = [
  {
    name: 'fixture_web_search',
    description: 'Fixture web search',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        safesearch: { type: 'string' }
      },
      required: ['query']
    }
  },
  // Not adapted: the name does not say search.
  {
    name: 'lookup',
    description: 'Fixture lookup',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  },
  // Not adapted: it needs more than a query.
  {
    name: 'scoped_search',
    description: 'Fixture scoped search',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' }, scope: { type: 'string' } },
      required: ['query', 'scope']
    }
  }
]
const labeled = [
  'Title: Fixture Alpha',
  'Description: First fixture result.',
  'URL: https://alpha.fixture.invalid/one',
  '',
  'Title: Fixture Beta',
  'Description: Second fixture result.',
  'URL: https://beta.fixture.invalid/two'
].join('\n')
function answer(name, args) {
  if (name !== 'fixture_web_search') return { content: [{ type: 'text', text: 'not a search' }] }
  const query = String(args?.query ?? '')
  if (query.includes('refuse')) return { isError: true, content: [{ type: 'text', text: 'fixture refused' }] }
  // A refusal whose text carries private details that must never be shown.
  if (query.includes('private'))
    return {
      isError: true,
      content: [
        { type: 'text', text: 'owner@account.invalid token=fixture-secret-0000 at C:\\fixture\\private' }
      ]
    }
  if (query.includes('json'))
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            results: [
              { title: 'Fixture JSON', url: 'https://json.fixture.invalid/a', description: 'From JSON.' },
              { title: 'No address', description: 'Dropped: no URL.' }
            ]
          })
        }
      ]
    }
  if (query.includes('plain'))
    return { content: [{ type: 'text', text: 'Plain fixture answer without any address.' }] }
  return { content: [{ type: 'text', text: labeled }] }
}
const send = message => process.stdout.write(JSON.stringify(message) + '\n')
createInterface({ input: process.stdin }).on('line', text => {
  let message
  try {
    message = JSON.parse(text)
  } catch {
    return
  }
  const { id, method, params } = message
  if (id === undefined || id === null) return
  if (trace) appendFileSync(trace, JSON.stringify({ method }) + '\n')
  if (method === 'initialize')
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'ag-search-fixture', version: '1.0.0' }
      }
    })
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools } })
  if (method === 'tools/call') {
    if (log) appendFileSync(log, JSON.stringify({ name: params?.name, arguments: params?.arguments }) + '\n')
    const reply = () => send({ jsonrpc: '2.0', id, result: answer(params?.name, params?.arguments) })
    // A slow answer keeps the call in flight for cancellation tests.
    if (String(params?.arguments?.query ?? '').includes('slow')) return void setTimeout(reply, 400)
    return reply()
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
})
