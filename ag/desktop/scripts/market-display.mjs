// Discover accepts customer-supplied index URLs. A relative icon is resolved
// against that URL before the client sees it. Never fetch a redacted URL.
// These functions ship inside the pinned factory, without build-time imports.
function agPrivateMarketURL(value) {
  try {
    const url = new URL(value)
    if (url.password || (url.username && url.protocol !== 'git+ssh:')) return true
    // Check nested Git path/ref options as well as HTTP paths and queries.
    const labelled =
      /[/?#;&=\\](?:_?auth(?:[_-]?token)?|access[_-]?token|token|_?password|api[_-]?key|sig|(?:x-amz-)?signature)[=/:\\]/i
    // Settings can retain a noncanonical address. Check its original path
    // before URL normalization can collapse a labelled segment with "..".
    let path = value.replace(/^[a-z+]+:\/\/[^/?#\\]*/i, '')
    for (let i = 0; i < 4; i++) {
      if (labelled.test(path)) return true
      if (!/%[\da-f]{2}/i.test(path)) return false
      path = decodeURIComponent(path)
    }
  } catch {
    // A malformed address or escape must not reappear in an error label.
  }
  return true
}

function agMarketAddress(value, position) {
  if (!agPrivateMarketURL(value)) return value
  const url = URL.canParse(value) ? new URL(value) : null
  const origin = url?.host ? url.protocol + '//' + url.host + '/' : ''
  return origin + '… (' + (position + 1) + ')'
}

export function marketDisplay(source, replace) {
  const label = 'function indexLabel(index,resolveText){'
  source = replace(source, label, [agPrivateMarketURL, agMarketAddress, label].join('\n'))
  source = replace(source, 'new URL(index.url).host:index.url', 'new URL(index.url).host:"…"')

  // GitHub's duplicate-name suffix can include the raw path or ref. Keep
  // the actual ID for selection and use the same ordinal as the remove row.
  source = replace(
    source,
    'indexes.map(index=>{const github=githubIndexName(index,resolveText);',
    'indexes.map((index,position)=>{const address=agMarketAddress(index.url,position);' +
      'if(address!==index.url)return{id:index.url,label:index.title===void 0?address:' +
      'resolveText(index.title)+" · "+address};' +
      'const github=githubIndexName(index,resolveText);'
  )
  source = replace(source, 'state.indexes.map(index=>', 'state.indexes.map((index,position)=>')
  source = replace(source, 'SourceRow,{index,t,face,saving:', 'SourceRow,{index,position,t,face,saving:')
  source = replace(
    source,
    'function SourceRow({index,t,face,saving}){',
    'function SourceRow({index,position,t,face,saving}){const address=agMarketAddress(index.url,position);'
  )
  source = replace(source, 'children:index.url}', 'children:address}')
  source = replace(source, 'removeSourceNamed`,{url:index.url}', 'removeSourceNamed`,{url:address}')
  source = replace(
    source,
    'children:index.error}',
    'children:address===index.url?index.error:t("readFailed")}'
  )

  // Use the built-in artwork fallback at all three presentation sites.
  return replace(
    source,
    'return src===void 0||src===failed?',
    'return src===void 0||src===failed||(!src.startsWith("data:")&&agPrivateMarketURL(src))?'
  )
}
