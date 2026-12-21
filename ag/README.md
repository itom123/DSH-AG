# AG Desktop development

AG Desktop builds from the published DSH release in `ag/desktop/scripts/dsh-sources.json` (currently `dsh-v0.3.0-rc.1`), matching the runtime dependencies. The tree outside `ag/` is pinned separately by `tracking.ref`. Where its files differ, builds use the release copies, not the checkout copies. These checks do not certify the runtime or any installer.

## Branches

| Branch                                                                                                          | Purpose                                                                                                      |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [ag/desktop-0.8.2](https://github.com/itom123/DSH-AG/tree/ag/desktop-0.8.2/ag)                                  | Fixed source export for the private packages. The inventory in inputs.json belongs to this revision.         |
| [ag/desktop-0.8.2-evidence](https://github.com/itom123/DSH-AG/blob/ag/desktop-0.8.2-evidence/ag/BUILD-0.8.2.md) | Checksums, scope and verification limits.                                                                    |
| ag/desktop-current                                                                                              | Automatically refreshed upstream source with the original AG overlay. Keep this branch free of direct edits. |
| ag/develop                                                                                                      | Shared integration branch. Start feature branches here and review changes against this branch.               |
| master                                                                                                          | Preserved fork baseline. Do not merge desktop changes here.                                                  |

## Work from GitHub, VS Code or T3 Code

Open the repository root. Use one writer per checkout. Check `git status --short --branch` before switching and commit ongoing work on its own branch. Run the following in a clean checkout.

```sh
git fetch origin --no-tags
git switch ag/develop
git pull --ff-only origin ag/develop
git switch -c ag/feature/short-description
python -I -B ag/verify.py --source-only
```

Push the feature branch explicitly and target a pull request at **itom123/DSH-AG → ag/develop**. Check the repository and branch selectors before submitting. A fork can default to the upstream repository. Keep server code, local profiles, model files, keys, installers and private evidence outside Git. Preserve notices and the original DSH paths.

## Upgrade procedure

1. Fetch the official master branch through a read-only upstream remote. Compare it with origin/ag/desktop-current outside ag/. If the sync is stale or the trees differ, inspect upstream workflow changes and path collisions before starting.
2. Create a new upgrade branch from ag/develop. Merge the selected upstream commit normally, preserving AG history. Never reset development to the automatic branch. Require an empty `git diff --name-only <tracking.ref> HEAD -- . ':(exclude)ag/**'` after integration.
3. Run the source check above with `--archive <path>` to verify the pinned source hashes against the release Git objects and cross-check the archive without extracting it. Review the reported drift between the release and tracking inputs.
4. Build the exact upstream workspace in isolation with its pinned package manager. Verify the entire dependency graph, native binaries and platform helpers against that commit. Regenerate the desktop manifest and lock together in an isolated AG project. Do not substitute a same-version registry package or manually change a runtime stamp.
5. Review the DSH session, permissions, context, subagent, plugin, connector and IPC changes. Preserve the AG update settings and retired Graph behavior. Run the native UI, package and regression checks, including old-write/new-append/old-read continuity, revocation, account switching and interrupted upgrade recovery.
6. Build both editions on Windows x64 and macOS arm64 from one reviewed source revision. Pin the new predecessor inventories and validate real setup and rollback on disposable machines. Keep test packages in an unpublished draft. Publish production updates only with platform signing, approved offline update signatures, independent verification and authenticated service acceptance.

The 0.8.2 public export excludes internal documentation, a QA launcher, private review files, artwork and fonts. Two fixture examples were anonymised. The original 906-input inventory documents the scope. Source verification cannot prove that the public checkout alone can reproduce the private installers.

## Instruction files

The pinned DSH `0.3.0-rc.1` loader reads user-global `AGENTS.md` files from `$DSH_HOME` and `$DSH_AGENTS_HOME`, then project files from the discovered root to the working directory. In each project directory it checks `AGENTS.md`, `CLAUDE.md`, `AGENTS.local.md` and `CLAUDE.local.md` in that order; `.git` is the default root marker. It follows final-component file symlinks and emits matching trimmed content only once per candidate group, retaining the earlier candidate's heading.

AG Desktop mounts this loader in the tool-enabled profile through `dsh-base` with a 65,536-byte chain budget. Chat-only turns use the same loader when AG instruction text is present, with a 12,288-byte budget and an ephemeral `.git` project containing the approved AGENTS text. AG's Settings integration deliberately offers only approved files from `.dsh/AGENTS.md`, `.agents/AGENTS.md`, `.codex/AGENTS.md`, `.config/opencode/AGENTS.md` and `.gemini/GEMINI.md`; it excludes private Claude files such as `~/.claude/CLAUDE.md` and never imports them into a session. The focused `tests/instruction-files.test.ts` test covers candidate order, root-to-nested discovery, symlinks, deduplication and this exclusion policy.
