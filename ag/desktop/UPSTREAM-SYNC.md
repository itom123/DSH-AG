# Updating the pinned upstream source

Keep fork `master` as an upstream mirror and AG additions under `ag/desktop/`. The current immutable source pin is recorded in `upstream-pin.json`. A version label or moving branch is not an artifact identity.

1. Verify the exact public fork and official URLs, current full SHAs, ancestry, visibility and workflow triggers. Preserve the previous source and AG mapping. Stop if upstream owns the AG directory or history is incompatible.
2. Review candidate changes to all manifests, workspace patterns, locks, overrides, declared patches, build scripts, hooks, native download inputs, exports, licenses and trust-sensitive APIs. `tools/upstream_sync.py` supplies read-only Git identity/change/dependency reports; it does not certify physical files or runtime behavior. `Refresh-Upstream.ps1` fetches explicit tracking refs only; it does not merge, install, build or push.
3. Start a fresh ordinary clone directly at the reviewed official commit and reapply reviewed AG additions linearly. Do not copy upstream history, merge an obsolete AG base into master, edit upstream source or inject installed/generated-code transforms.
4. Regenerate independently pinned Git inventories, source-materialization metadata and exact dependency/artifact identities. Preserve official attributes, real symlinks, modes, lock and declared patch policy. Reject arbitrary normalization, placeholders and registry substitutions. Check deliberate corruption is rejected.
5. Resolve the complete official source-workspace build graph, including private and build/dev packages. The dependency planner is not a lock resolver. Public release packs omit private packages and cannot manufacture private exports. Review every AG consumer against supported public interfaces or an AG-owned carrier with equivalent checks.
6. Obtain exact builds, frozen AG dependency resolution, offline reinstall, source/runtime parity and named behavior/platform/account evidence before changing held entry points. Preserve consent, lower user limits, pending decisions, cancellation, completed output and no replay. Receipts for an older pin do not certify a new one.

See [build prerequisites](EXACT-SOURCE-BUILD.md). Review public bytes and the complete branch diff before publishing a later source snapshot. No update tool grants build readiness, automatically enables a runtime, merges or publishes.
