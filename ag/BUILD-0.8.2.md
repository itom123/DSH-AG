# AG Desktop 0.8.2 private test builds

This record identifies the four unsigned installers by SHA-256. No installer or signing key is published here. A matching digest identifies the bytes. It cannot authenticate a publisher.

## Source

The [fixed source export](https://github.com/itom123/DSH-AG/tree/5fd25f45ebfde4298435ff802be2f16536685ab6/ag) uses DSH 0.3.0-rc.1 at `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`. The moving branch ag/desktop-current can contain newer upstream code. Use the fixed commit when comparing these packages.

The [input manifest](inputs.json) lists all 906 inputs. Of those, 879 exported files match the build inputs byte for byte, two test files contain anonymised examples and 25 inputs are omitted. Reproducing the packages requires the omitted inputs and external build dependencies.

Manifest SHA-256 is `ca8f07174c157b6914f325203d5a79c4c99c2dcb14ad56f4ba267f1b5c9b345c`.

## Installer digests

| Edition | Platform | File | Bytes | SHA-256 |
| --- | --- | --- | ---: | --- |
| Personal | Windows x64 | `AG-Desktop-0.8.2-win-x64-setup.exe` | 466526959 | `f59142becd1d98123ac66601ee7a0d16bdb8e71acf460153c260c5c2a56779d1` |
| Personal | macOS arm64 | `AG-Desktop-0.8.2-mac-arm64.pkg` | 598156229 | `4ca5e192c9a5699b404f6af5507f968d5cea76ca82e073bff695cd57b1ea6ff5` |
| Employee | Windows x64 | `AG-Desktop-Managed-0.8.2-win-x64-setup.exe` | 462547716 | `84bb86cfdc29aa82274aa9f26353b5f1188e94af2957c7374204009ec6ff71bd` |
| Employee | macOS arm64 | `AG-Desktop-Managed-0.8.2-mac-arm64.pkg` | 598102647 | `5cc8d4dde88abbfd0c8b311ab5c10c8d627c8248b11a8dfa609a2049eabe449f` |

## Verification limits

Both Windows installer streams passed payload checks. Isolated file exchange rehearsals for both editions passed rollback before commit, retry and same-version repair with zero moves. The rehearsals simulated shell registration. They did not run the installer against a live registry or user profile.

Both macOS packages passed expansion and package metadata checks. The apps use local ad hoc signatures. The packages are unsigned and unnotarized.

These checks do not establish a successful live installation, user data migration or production update eligibility. These builds are excluded from automatic distribution.
