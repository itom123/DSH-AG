import { workspaceAccessGuard } from './workspace.mjs'

// Main-process identity owner supplies known application/store/runtime roots.
// No default policy and no approval/environment bypass. This is a read-only
// path check; it does not authorize a native launch or lease the filesystem.
export async function admitSelection(roots, path, signal = new AbortController().signal) {
  return workspaceAccessGuard(roots)(path, signal)
}
