# Managed control plane

Private integration candidate for after personal acceptance. Only the separate managed target selects main.ts and preload.ts. Personal Desktop has no runtime switch into the managed edition. Keep one main-process controller and one writer for the managed installation. Never let the renderer choose an origin, file, account, credential, path, policy or signer.

## File layout

All production paths below are relative to `desktop/src/main/managed/`.

| Path | Responsibility |
| --- | --- |
| `main.ts`, `preload.ts`, `desktop.ts` | Dedicated app identity, power and quit events, typed isolated input, gate and workspace lifetime |
| `route.ts`, `bench.ts` | Current catalogue, chat and still-image dispatch, restricted DSH operations and employee-scoped storage |
| `../../ui/managed/ManagedShell.vue`, `../../managed-desktop.ts` | Managed renderer and shared channel validation |
| `index.ts`, `client.ts`, `deps.ts` | Public main-process imports, exact HTTPS origin policy, composition |
| `controller.ts`, `contract.ts`, `status.ts` | State machine, typed readers, credential-free status and outcome types |
| `power.ts`, `protected-store.ts`, `keys.ts` | Power event adapter, encrypted file adapter, separate managed installation identity |
| `wire-port.ts` | Device calls and gateway grants, per-call dispatch tracking |
| `proof/{index,client,wire}.ts` | Only client implementation of challenge, nonce consumption, exact signed bytes, routes and HTTP |
| `reads.ts`, `quota/{index,contract,strict-json,quota,catalogue,errors}.ts` | Session-bound reads, strict parsing, model decisions, error semantics and translated views |
| `desktop/tests/managed-control/` (repository relative) | Isolated tests, synthetic fixture, proof vector, in-memory peer and fault injection |

## Main worker

Import `createManagedClient`, `fileProtectedStore` and `attachPowerEvents` from `./managed/index.ts` after platform readiness. Supply an exact trusted HTTPS origin, an independent protected record such as `join(userData, 'managed', 'managed.bin')`, platform crypto, and a clock implementing `now()`, `monotonic()` and `setTimer(ms, callback)` returning a cancel function. Use epoch milliseconds and a nondecreasing elapsed clock. Leave `testLoopback` unset. The public client returns `{ lifecycle, wire }`. Use the lifecycle for all operations. Restrict wire access to main-process diagnostics such as `advertised()`. Direct calls bypass application policy.

Gate from construction. Implement `engine.gate(reason)` synchronously across engine, UI, IPC and new work. Only `engine.open(view)` enables the bound employee. Clear personal finance, cached views and bridges before switching surfaces. Keep all personal state, storage, signing and entitlements separate. Attach power events before `await lifecycle.start()`. Call `resume()` after clock changes. On teardown detach power events, call `dispose()`, then await `storageSettled()` before reusing the store. A new process must own the store exclusively.

The encrypted record binds origin, device, credential, employee, group and current authority with a consistency digest. The private key must reconstruct the recorded installation. The digest detects misrouting or accidental splicing. Integrity and rollback resistance require a trustworthy platform store. Never import legacy lab records without a matching scope. The file adapter flushes encrypted temporary bytes and renames in the same directory. Acknowledgement is the process-crash boundary. Power-loss durability and platform-specific keychain behavior still need validation.

A valid proof for PIN sign-in, lock or sign-out pauses before dispatch for a durable retirement marker. The marker contains only kind and a time hint. It carries no PIN, nonce, access token or new secret. A crash with an armed marker owes at least one full 60-second monotonic window and a confirmed retirement before another PIN. A proven unsent failure adds no window. A crash between committing the marker and dispatch is indistinguishable from dispatch. A request already accepted by the server can outlive proof expiry. Absolute ordering of such transactions needs server-side serialization.

A failed write gates the controller and reports `STORAGE_UNAVAILABLE`. Preserve any existing non-resumable guard. When a previous refresh grant could reopen, the controller attempts to clear the managed file, which can require fresh pairing. If both replacement and clearing fail, disk state is unconfirmed. Keep the integration gated and resolve storage or owner revocation before restart. Never retry a PIN automatically.

## UI worker

Import types only from `status.ts`. Project safe status and fixed views through an allowlisted bridge. Use `startPairing` and `cancelPairing`, `setInitialPin`, `signIn` and `cancelSignIn`, and the separate `requestPinReset`, `setResetPin`, `cancelPinReset` flow. Clear transient PIN and invitation inputs. Never log arguments or expose raw device JSON, secrets, HTTP data, exception objects or the protected file. Use matching code and expiry from status. No employee or group selector.

`lock()` and `signOut()` retain registration. `disconnect()` gates this installation and leaves only protected revocation authority while pending. Show `revocation` until confirmation. `forgetPendingDisconnect()` explicitly abandons the retry and cannot claim confirmation. `flushRetirement()` retries on reconnect. Treat `signInAfter` as a display estimate only.

Use `readQuota(lifecycle)` and `readCatalogue(lifecycle)`. Pass only safe views to UI. Unknown quota is unavailable. Never sum device observations. Check `modelChoices` and `checkModelRequest` against the latest `binding()` and image permission separately for each operation. Use translated issue views for approved codes. Middleware and HTTP fallbacks are display hints only. Proof accepts a single typed flat or gateway error at a supported status. Only the generic masked failure can retain another error status.

In v1, treat signed control replies and error DTOs as closed records. Require application/json (optional UTF-8 charset), one unambiguous JSON object, a contract status and exact code/message equality. A device error is flat. The gateway may return a flat pre-authentication refusal or a single nested error with type permission_error or managed_error. Additional fields including data, diagnostics, an inconsistent message or a different type are not extensions granting authority. Gate the current session and retain pairing for a fresh policy check. A disconnect acknowledgement is exactly {ok:true} or an authoritative matching retirement error. Anonymous probes, numeric middleware envelopes, model metadata and SSE hints cannot erase an installation. Capability flags are negotiated separately. Model content is projected by the stream filter.

## Stream worker

Import `GatewayRequest`, `GatewayGrant` and `GatewayFailure` from `index.ts`. Call `lifecycle.gateway('chat' | 'images' | 'models', request)` with exact bytes, an abort signal and an explicit deadline. Use `imageRequestBody` for a single still. On success hand the unread response to the separate managed reply filter in main. Check `grant.isCurrent()` before each delivery and observe `grant.signal`. Consume or cancel the body and call `grant.release()` in finally. Do not expose headers, raw stream bytes or response objects. No automatic replay. Keep response limits, SSE handling, privacy and settlement in their own worker.

## Verification boundary

The fixture and wire pins start with AF8BABF2 and 3E27A6AE. Set `HARNESS_MANAGED_DOCS` to the frozen docs directory for the drift test. The quota tests default to the pinned fixture copy under `desktop/tests/managed-control/fixtures/`. Exercise the composition with `tests/managed-join.test.ts` and reply authority with `tests/managed-control/error-authority.test.ts`. Use a single Node process, test isolation disabled, concurrency one and networking disabled. Synthetic tests use memory-backed ports. They cannot verify OS encryption, native windows, real Host shutdown, service compatibility or packaging.

After personal acceptance and release of the execution hold, the distinct target is `build:managed`. Package with `package:managed:win` and then `installer:managed:win`, or `package:managed:mac` on the designated Apple silicon builder. Repeat the protected checks for each edition with fresh runtime inputs. Check both installs side by side, update each independently and verify the original personal profile, history, consent and signing identity. Keep the managed package private pending independent acceptance.
