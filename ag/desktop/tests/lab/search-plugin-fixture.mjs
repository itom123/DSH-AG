// A third-party web search plugin stand-in for the search-choice labs: its
// provider is always usable, answers from fixed data and records each query.
// It reaches no network.
import { appendFileSync } from 'node:fs'

export const name = 'lab-search-plugin'
export const inject = ['web']
export function apply(ctx, config) {
  ctx.web.registerSearchProvider({
    id: 'lab-plugin-search',
    title: 'Lab search plugin',
    description: { en: 'A third-party search plugin stand-in.', zh: '第三方搜索插件替身。' },
    available: () => true,
    async search(request) {
      if (typeof config?.calls === 'string')
        appendFileSync(config.calls, JSON.stringify({ query: request.query }) + '\n')
      return { sources: [{ url: 'https://beta.fixture.invalid/', title: 'Beta fixture' }], truncated: false }
    }
  })
}
