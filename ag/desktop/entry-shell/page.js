/* Dedicated local page: no HTML injection and no outbound or privileged action. */
window.agEntry.readiness().then(report => {
  document.title = report.identity.name
  document.getElementById('status').textContent = report.identity.name + ' · Runtime held'
  document.getElementById('source').textContent = report.upstreamCommit
  const list = document.getElementById('holds')
  for (const hold of report.holds) {
    const item = document.createElement('li')
    item.textContent = hold.text
    list.append(item)
  }
}).catch(() => {
  document.getElementById('status').textContent = 'Local status unavailable. Runtime remains held.'
})
