# AG Desktop visual identity

`src/strike.css` is the executable source of truth for the approved 2026-12-18 standard. Both shells and the native workspace load it. `src/native/vi-register.json` is the component register and a checked snapshot of the approved declarations, not a second palette to edit or import into the app. Legacy Strike tokens stay live until their consumers migrate.

Use the `--ag-vi-type-*`, spacing, geometry, interaction and motion roles for new work. Apply size and line height separately to preserve user scaling. Code inherits host size and line height. Match interaction surfaces with ink; for nested surfaces use the registered ink share with the actual base surface and recheck contrast. Tints alone do not identify a selected state. Status roles need a distinct icon and explicit text. Use the focus ring with its offset and add isolation on mixed backgrounds. Observe system forced colors and reduced motion; reduced motion removes cosmetic transitions and travel, not immediate action feedback or the tooltip dwell delay.

Components must not hard-code colours, shadows, font sizes, easings or negative margins (§01.2). To register a component, give it a stable ID, list its owning files, reference size and allowed role tokens, and account for every §04 state (with a reason where not applicable). Check combined states, both themes, forced colors, keyboard operation and zoom. Register exceptions explicitly before using them.

For approved token changes, edit CSS first, then refresh the snapshot against it and update the approval assertions. Run `node --test tests/vi-tokens.test.ts`. The stylesheet debt baseline is an upper bound, not permission to add literals; reduce the recorded debt when removing occurrences.

## Dev-build evidence tier

The dev tier screenshots the locally built Personal review entry (`dist/main/review.mjs`) in the project's reviewed Electron (`node_modules/electron/dist/electron.exe`, pinned to the same digest as packaged screens) against the lab's loopback fake service. It runs on Windows x64 only and is admitted only with `AG_DEV_EVIDENCE=1`. `devFixture` in `tests/lab/screen-launch.mjs` creates one one-use permit per launch for the exact request (disposable profile under `.tmp-native/dev`, isolated `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`TEMP`, `System32`-only `PATH`, loopback `AG_REVIEW_ORIGIN`, no `AG_SHIPPED`, `ELECTRON_*`, `NODE_OPTIONS` or `PLAYWRIGHT_*`). The Playwright policy checks it before the launch and again at the spawn, and the launcher owns and joins the child, as for packaged screens. A dev permit never satisfies a packaged screen check.

The loopback origin puts the review entry in lab mode, so the driver opens the workbench with the shell's own `ag.harness` request. `tests/lab/vi-screens.mjs` then captures each surface (workspace, window controls, both sidebars, the model menu and list, and the General, account, group models, instructions, skills, images and environment settings) at 670×540 and 1250×769 in light and dark. A surface it cannot reach is listed in `vi-matrix.json` with the reason. Each PNG has a same-name JSON receipt (`schema: "ag-dev-evidence/1"`, `tier: "dev"`) with the source SHA and dirty state, DSH release and pin, review entry SHA-256, platform, OS, logical window size, crop, device scale, content zoom, language, theme, screen name and PNG SHA-256.

From `ag/desktop`, after installing dependencies (including the Electron binary, `node node_modules/electron/install.js`, which the `ignore-scripts` install skips) and running `pnpm run build`:

```sh
node tests/lab/vi-dev.mjs --out "E:/AG Development/design/evidence/vi-dev-after-<shortsha>"
```

The output directory must be new or empty. Add `--chinese` to keep the Chinese interface. The output is development evidence only: `test-native`, `test-mac`, `screen-preflight`, `qa-screens`, cross-screen comparison and customer receipt validation refuse the dev environment or dev-tier receipts (`scripts/evidence-tier.mjs`). The packaged evidence path remains pinned to `build.json`, `AG_SHIPPED`, exact staged runtime bytes and the reviewed Electron shell.
