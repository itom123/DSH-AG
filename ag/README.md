# AG Desktop 0.8.2

This directory contains the desktop client source used for private Windows x64 and macOS arm64 test packages in Personal and Employee editions. The parent repository supplies DeepSeek Harness (DSH). AG adds the account and permission checks, desktop presentation, native packaging and AG update settings.

## Source and provenance

- `ag/desktop-0.8.2` preserves the package baseline at DSH `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` (0.3.0-rc.1).
- `ag/desktop-current` tracks upstream master with this AG source alongside it. Newer DSH revisions require compatibility testing before building a release. Upstream sync does not alter the package lock, the build pin or any installed app.
- Run `python -I -B ag/verify.py` from a full checkout to verify the export and compare the upstream inputs. A mismatch identifies files that need review. A clean check covers file identity only.

[inputs.json](inputs.json) records SHA-256 for all 906 build inputs. The export contains 879 byte-identical files and two test files with anonymised examples. The omitted 25 files include internal review material, documentation, a machine-specific QA launcher, artwork and fonts. Keep the original relative locations of the desktop and its shared frontend files. Retrieve missing inputs through the project owner and verify their hashes before using them.

The desktop uses Node.js 26.13.1 and pnpm 9.15.9. Use an isolated copy of the AG directory outside the upstream workspace for dependency preparation. Preserve the lockfile, disable lifecycle scripts and supply the verified DSH source archive, platform dependencies, build origin, native tools and authenticated prior installer inventories. The public checkout alone cannot reproduce a complete signed installer. See [package scripts](desktop/package.json), [source checks](desktop/scripts/dsh-sources.json) and [third-party notices](desktop/notices/).

## What the client does

DSH manages sessions, context, subagents, plugins and connectors. AG checks the selected service and account permissions. Model requests send conversation content to the authorised service and may incur charges. Connectors can send data to their configured services. The former Graph editor and dispatch are retired. Legacy records are retained. Historical source and regression fixtures can still contain references to retired features.

These test packages have no production update trust provisioned. AG Settings replaces DSH core updating. The client must refuse automatic installation until signing trust and the operating-system handoff are provisioned and verified. The server, private keys, customer profiles, installers and build records are excluded. No production release, live upgrade, billing or data migration result is implied.
