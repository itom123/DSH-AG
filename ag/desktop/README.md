# AG Desktop

AG Desktop is the Electron desktop application for AG. It embeds DeepSeek Harness (DSH) as
published npm packages (`@deepseek-ai/dsh*`, currently `0.4.0-rc.2`) under an AG-owned shell,
runtime adapters and update machinery. Desktop code lives in `ag/desktop/`; everything outside
`ag/` is upstream DSH and stays byte-identical to its pinned commit.

## Editions

Two editions are built from one source tree:

| Edition              | Renderer entry                                                       | Main process               | Preload                       | Bridge            |
| -------------------- | -------------------------------------------------------------------- | -------------------------- | ----------------------------- | ----------------- |
| Personal             | `src/ui/main.ts`, mounting `src/ui/App.vue`                          | `src/main/index.ts`        | `src/main/preload.ts`         | `window.ag`       |
| Employee ("managed") | `src/ui/managed/main.ts`, mounting `src/ui/managed/ManagedShell.vue` | `src/main/managed/main.ts` | `src/main/managed/preload.ts` | `window.employee` |

The Employee edition's account, pairing, quota and access controls live under `src/main/managed/`
and are deliberately separate from Personal. A feature shared by both editions changes both shells
and the shared `src/native` workspace view.

## Requirements

- Node >= 26.13.1.
- pnpm 9.15.9, supplied through the `PNPM_CJS` environment variable pointing at the absolute path
  of its `bin/pnpm.cjs`. Scripts that call a nested pnpm (`dev`, `package:*`) go through
  `scripts/build-pnpm.mjs`, which refuses any other pnpm. Run those scripts through `pnpm run`,
  never `node scripts/...` directly.
- Install dependencies from `ag/desktop` with
  `pnpm install --frozen-lockfile --ignore-workspace`. AG Desktop is not part of the upstream
  pnpm workspace, and `.npmrc` sets `ignore-scripts`.

## Local prerequisites

Private brand assets (fonts and the brand mark PNGs) and the Electron binary must be provided
locally for builds and captures. Maintainers provide them outside Git. The `ignore-scripts` install
skips the Electron binary, so it must be installed locally before `pnpm run dev`, the dev-tier VI
capture or any lab launch.

## Commands

Run from `ag/desktop` with `PNPM_CJS` set.

| Command                                                 | What it does                                                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm run typecheck`                                    | `vue-tsc --noEmit`.                                                                                                                                                            |
| `pnpm run format:check`                                 | Prettier check (no semicolons, single quotes, width 110).                                                                                                                      |
| `pnpm run test`                                         | Serial Node test run of `tests/*.test.ts`.                                                                                                                                     |
| `node --test --test-concurrency=1 tests/<file>.test.ts` | One test file; add `--test-name-pattern "<name>"` for one test.                                                                                                                |
| `pnpm run test:managed`                                 | Serial Employee control tests, `tests/managed-control/**/*.test.ts`. Not picked up by `pnpm run test`.                                                                         |
| `pnpm run test:updates`                                 | Serial updater tests, `tests/lab/update-*.test.mjs`.                                                                                                                           |
| `pnpm run build`                                        | Personal build: Vite renderer plus `scripts/build.mjs`.                                                                                                                        |
| `pnpm run build:managed`                                | Employee build: `vite build --mode managed` plus `scripts/build.mjs --managed`.                                                                                                |
| `pnpm run dev`                                          | Personal only. The managed renderer refuses a dev server.                                                                                                                      |
| `node tests/lab/vi-dev.mjs --out <new-dir>`             | Dev-tier VI capture of the locally built review entry, after `pnpm run build`. The directory must be new or empty. Add `--chinese` to keep the Chinese interface. See `VI.md`. |

## Script roles

- **Build staging**: `dev`, `build`, `build:managed`, `prepare:review` and `prepare:installer`
  stage the renderer, main process and runtime, and prepare local lab fixtures or the installer
  compiler for packaging.
- **QA and evidence gates**: `typecheck`, `format:check`, `test`, `test:managed`, `test:updates`,
  `test:native`, `verify:native`, `qa:cross-screens`, `test:lab`, `test:desktop`,
  `verify:managed:win` and `verify:managed:mac` check source, units, native views or packaged
  output.
- **Release and packaging**: `package:win`, `package:mac`, `package:review`, `package:managed:win`,
  `package:managed:mac`, `installer:win` and `installer:managed:win` build packages and installers.
  Packaging, installers and signing are release work and are not part of a source edit.

## Windows setup

`scripts/installer.mjs` turns a packaged app folder into one setup program. It packs all files into
blocks that Windows can unpack in parallel (`scripts/windows/PackPayload.cs`), compiles the install
helper, and compiles `scripts/setup.nsi` around both. The NSIS part draws the window, unpacks the
helper and the payload to its temporary folder, and follows the helper. The helper does the rest:

- `InstallPayload.cs` unpacks files in parallel and checks each one against the digest compiled into
  the helper while it writes it.
- `InstallEngine.cs` prepares the new version in a private folder beside the installation, then
  swaps whole folders in one Windows transaction. Stopping setup by force or losing power leaves either
  the old version or the new one. Where Windows cannot run transactions it does the same steps one
  by one, reverses them if one fails, and repairs a cut-off run the next time setup runs. Personal
  files in the folder move to the new version. Old files are deleted only if they are unchanged;
  edited ones are kept in a folder named `<Edition> (kept files <version>)`.
- `InstallShell.cs` keeps the Start menu shortcut and the Windows uninstall record, and lists the
  helper's commands and exit codes.

A silent setup (`/S /D=<new folder>`) is a trial without a shortcut or a record. It never replaces
anything.

Setup only replaces versions it knows. Every build writes `installer-<version>.json`, the table of
its files, beside the setup, and its history entry to `.tmp-build/installer.json`. When a build is
released, copy the table to the `AG_INSTALLER_HISTORY` folder and add the entry to
`scripts/installer-helper.mjs`. Give every build that people install its own version number: setup
refuses to replace a different build with the same number, because the uninstaller differs.

`tests/installer-engine.test.ts` covers the helper with invented releases, including a stop and a
killed process at every step. `node tests/lab/installer-preview.mjs --out <new-dir>` photographs every
setup page in both languages without installing anything.

## Test tiers and evidence tiers

Test tiers:

1. Source checks: `typecheck`, `format:check`, and `ag/verify.py --source-only` for upstream
   provenance.
2. Unit tests: `pnpm run test`, `pnpm run test:managed` and `pnpm run test:updates`. They run
   serially under Node's test runner.
3. Dev capture and native view runs: `tests/lab/vi-dev.mjs`, `test:native`, `test:lab` and the lab
   scenarios under `tests/lab/`.
4. Packaged and installed checks: `test:desktop`, `verify:managed:*`, `qa:cross-screens` and the
   packaged suites produced by the release scripts.

Evidence tiers:

1. **Source** - the change is present in the reviewed source.
2. **Unit** - a serial Node test or check passes on that source.
3. **Dev capture** - receipts from `vi-dev.mjs` (`schema: "ag-dev-evidence/1"`, `tier: "dev"`)
   made from the locally built review entry. Development evidence only.
4. **Packaged** - receipts from a built package with the reviewed Electron shell. Packaged gates
   refuse the dev environment and dev-tier receipts (`scripts/evidence-tier.mjs`).
5. **Installed** - the packaged build installed and exercised through its installer.

Dev receipts never count as packaged evidence. Report the tier for every claim and name the
platform, edition and theme for any screenshot; anything not run is unverified.

## Further reading

- [`VI.md`](VI.md) - visual identity tokens, the component register and the dev-build evidence
  tier.
- [`../README.md`](../README.md) - branches, upgrade procedure and upstream pinning.
- [`scripts/dsh-sources.json`](scripts/dsh-sources.json) - the DSH release pin (`release`, `ref`,
  SHA-256 input hashes) and the separate `tracking` tree the rest of the checkout must match.
