# AG Desktop development

This branch stages a DSH core upgrade. It is not the source revision of the 0.8.2 installers. The selected upstream revision is `9e7a0955611d0ce6ad198b8b750cbb90ee1d120b`. Its package metadata says 0.3.0-rc.4, but it is 258 commits beyond the release tag. The desktop runtime still pins 0.3.0-rc.1. Do not package that combination.

## Branches

| Branch | Purpose |
| --- | --- |
| [ag/desktop-0.8.2](https://github.com/itom123/DSH-AG/tree/ag/desktop-0.8.2/ag) | Fixed source export for the private packages. The inventory in inputs.json belongs to this revision. |
| [ag/desktop-0.8.2-evidence](https://github.com/itom123/DSH-AG/blob/ag/desktop-0.8.2-evidence/ag/BUILD-0.8.2.md) | Checksums, scope and verification limits. |
| ag/desktop-current | Automatically refreshed upstream source with the original AG overlay. Keep this branch free of direct edits. |
| ag/develop | Shared integration branch. Start feature branches here and review changes against this branch. |
| master | Preserved fork baseline. Do not merge desktop changes here. |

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
2. Create a new upgrade branch from ag/develop. Merge the selected upstream commit normally, preserving AG history. Never reset development to the automatic branch. Require an empty `git diff --name-only <upstream-sha> HEAD -- . ':(exclude)ag/**'` after integration.
3. Verify the archive digest, source list and all module hashes. For this revision seven frame-forwarding inputs moved and five desktop inputs changed. Run the source check above. It checks the working files against Git objects and does not execute upstream code.
4. Build the exact upstream workspace in isolation with its pinned package manager. Verify the entire dependency graph, native binaries and platform helpers against that commit. Regenerate the desktop manifest and lock together in an isolated AG project. Do not substitute a same-version registry package or manually change a runtime stamp.
5. Review the DSH session, permissions, context, subagent, plugin, connector and IPC changes. Preserve the AG update settings and retired Graph behavior. Run the native UI, package and regression checks, including old-write/new-append/old-read continuity, revocation, account switching and interrupted upgrade recovery.
6. Build both editions on Windows x64 and macOS arm64 from one reviewed source revision. Pin the new predecessor inventories and validate real setup and rollback on disposable machines. Keep test packages in an unpublished draft. Publish production updates only with platform signing, approved offline update signatures, independent verification and authenticated service acceptance.

The 0.8.2 public export excludes internal documentation, a QA launcher, private review files, artwork and fonts. Two fixture examples were anonymised. The original 906-input inventory documents the scope. Source verification cannot prove that the public checkout alone can reproduce the private installers.
