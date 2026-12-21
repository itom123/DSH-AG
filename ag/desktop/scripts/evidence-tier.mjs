// The evidence tier markers that packaged gates refuse. Keep this module free of
// imports: playwright-policy.cjs requires screen-launch.mjs, which reaches it
// through qa-customer.mjs, and require() refuses any graph with top-level await.
export const DEV_TIER = 'dev'
export const DEV_SCHEMA = 'ag-dev-evidence/1'

export function assertPackagedEnvironment(env = process.env) {
  if (env.AG_DEV_EVIDENCE !== undefined || env.AG_DEV_EVIDENCE_OUT !== undefined)
    throw Error('Dev evidence cannot be used by packaged evidence')
}

export function assertPackagedReceipt(value) {
  if (value?.tier === DEV_TIER || value?.schema === DEV_SCHEMA)
    throw Error('Dev evidence cannot be used as packaged evidence')
  return value
}
