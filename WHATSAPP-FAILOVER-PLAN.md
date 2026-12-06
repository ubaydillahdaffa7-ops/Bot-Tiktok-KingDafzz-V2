# WhatsApp engine failover — staged rollout

## Production boundary
This branch is based on the restored production main commit. The connector now has an opt-in integration path controlled by `WHATSAPP_ENGINE_MANAGER_ENABLED=true`; the default is off, so the existing production connector remains in use. The branch has not been merged or deployed.

The managed Baileys adapter uses a separate per-tenant directory and encrypted session key. It does not read, overwrite, or remove the legacy `whatsapp-auth` directory or the legacy `baileys-auth` database slot.

## Engine order
1. `baileys` — isolated adapter and tenant-runtime integration completed.
2. `whatsapp-web.js` — independent project; browser runtime and memory gate pending.
3. `wppconnect` — independent project; browser runtime and memory gate pending.
4. `open-wa` — independent project; browser runtime and memory gate pending.

Only one adapter may own a tenant's WhatsApp connection. Each engine uses a distinct encrypted session key. Missing adapters are skipped, not simulated as connected.

## Stage 2 — isolated foundation
- Library-agnostic manager with serialized start/stop, per-engine session keys, pending-link state, and lifecycle-triggered failover.
- Baileys adapter uses its own per-tenant directory under `whatsapp-engine-sessions/baileys`.
- QR mode exposes QR data after the library event; text pairing is requested only after the WebSocket is open and only for an explicit phone number.
- Adapter returns `pending: true` while waiting for user linking; it never reports connected before Baileys emits `connection: open`.
- Handler bridge routes incoming private messages, group commands/moderation callbacks, and participant notices through the existing bot/group handlers.
- Fixed auth snapshot filename and phone-number regex escaping; added a regression test proving JSON session snapshots save and restore.

## Stage 3 — tenant runtime integration
- Added a per-tenant runtime facade and wired the connector's start, stop, logout, status, and send operations through it when the opt-in feature flag is enabled.
- Existing connector behavior remains the default when the flag is absent or false.
- Managed logout clears only the managed Baileys session slot and its isolated auth directory; it does not clear the legacy session.
- Added CI syntax checks for `connectors.js` and the tenant runtime, plus runtime tests.
- CI result for the stage 3 integration commit: 15 tests passed, 0 failed.

## Stage 4 — independent browser adapter scaffolds
- Added isolated adapter modules for `whatsapp-web.js`, WPPConnect, and open-wa. Each module loads its own independent package dynamically; no package or Chromium dependency was added to production `package.json`.
- Added mocked lifecycle tests for QR handoff, startup cancellation, and listener cleanup; expanded the GitHub Actions workflow to syntax-check and run those tests.
- GitHub Actions run #62 completed successfully: all 18 tests passed (0 failed), including the three new browser-adapter mock tests. This validates adapter wrapper behavior only, not real browser/package compatibility.
- The wrappers are scaffolds, not production-ready engines: they are not registered by the tenant runtime, have not been verified against installed real browser packages, and have not passed a live WhatsApp pairing test.
- Session persistence is not yet equivalent across engines. `whatsapp-web.js` currently uses isolated LocalAuth disk storage; WPPConnect uses its own token/profile storage; open-wa uses its session data path. These adapters do not yet implement a verified encrypted Supabase restore/save round trip. Do not enable them on an ephemeral Render filesystem.
- `whatsapp-web.js` and open-wa document QR and phone-number link-code flows. WPPConnect documents QR and a link-code callback in its API; verify the exact installed release before relying on it.

## Stage 5 — durable token storage (partial)
- WPPConnect now receives a custom `tokenStore` backed by the manager's `loadSession` / `saveSession` callbacks. The existing tenant store encrypts each `dafzz_platform_sessions.encrypted_payload` value with AES-256-GCM using the server-only `DAFZZ_ENCRYPTION_KEY`; ownership is scoped to the authenticated tenant.
- WPPConnect token updates are serialized before persistence, and the adapter can restore the previously saved token object on startup. Its logout path removes only its own engine-specific slot/profile.
- Added a mocked test for restoring a saved WPPConnect token and persisting a changed token through the store callback. GitHub Actions run #67 completed successfully: all 18 tests passed (0 failed), including WPPConnect token restore/persist callback test. Run #78 also passed syntax checks and all 18 unit tests, including whatsapp-web.js RemoteAuth archive restore/save and WPPConnect token persistence. The subsequent tiny change exposing `sessionSaved` and testing remote-session deletion on logout is committed after run #78; its CI rerun is not yet visible, so the latest head is not fully CI-verified.
- `whatsapp-web.js` now uses `RemoteAuth` with a custom store that saves/restores the library's compressed session archive through the manager callbacks. The tenant store encrypts this payload with AES-256-GCM before it is sent to Supabase. Archive size is capped at 4 MB; `remote_session_saved` is surfaced as `sessionSaved`, and logout removes the engine-specific remote slot. Mock tests cover archive restore/save and logout deletion.
- WPPConnect now uses a custom `tokenStore` backed by the same encrypted tenant callbacks. Token writes are serialized; mock tests cover restore, update, and persistence.
- The earlier open-wa non-portability note referred to older v4 browser-profile/session formats. Current v5 exposes an encrypted compact `sessionData` object that can be imported/exported when the same session encryption key is retained. The adapter now passes the saved object back to `create()` and persists `sessionData.**` events through the tenant-encrypted store. This does not make open-wa sessions compatible with other engines.


## Stage 7 — real API contract audit (in progress)
- Audited adapter calls against the current maintainers' documentation and corrected two integration assumptions before enabling any browser engine.
- WPPConnect's documented startup sequence is `create(options).then(client => client.start())`. The adapter previously treated the create promise as proof of readiness. It now starts the returned client and races the QR callback against actual startup completion; the manager receives `connected` only after `client.start()` resolves. It also recognizes the documented `disconnectedMobile` spelling. WPPConnect is treated as QR-first until a supported link-code API is verified for the pinned release.
- open-wa current v5 documentation supersedes the earlier v4 portability warning: it supports an encrypted compact `sessionData` object, a custom base64 32-byte encryption key, and `sessionData.**` lifecycle events. The adapter now accepts a stored session object, derives a dedicated open-wa key from the server encryption key using HKDF-SHA256, and persists updated compact session data through the tenant store. Session data remains engine-specific and cannot be imported into the other three engines.
- Added regression tests for WPPConnect's actual `client.start()` readiness gate, rejection when the method is missing, and open-wa v5 session restore/update/clear callbacks.
- The first test run exposed an incorrectly escaped QR assertion regex; it was corrected. Latest mock/syntax run #104 passed, and tenant isolation run #84 passed.
- Added a separate CI package API smoke step with pinned packages only in the GitHub Actions runner (not production dependencies): whatsapp-web.js 1.34.8, WPPConnect 2.4.8, and open-wa 5.15.1. This avoids the known compromised WPPConnect 2.4.1 release. The first smoke test found a CommonJS/ESM export-shape mismatch in whatsapp-web.js; its loader and the smoke test now support the default export shape. The workflow uses Node 24 for the current package set. GitHub Actions run #110 passed package installation, real entrypoint/API checks, syntax checks and all unit tests. No browser is launched in this smoke test.
- Official API references checked:
  - whatsapp-web.js Client/RemoteAuth and pairing-code API: https://docs.wwebjs.dev/Client.html and https://docs.wwebjs.dev/RemoteAuth.html
  - WPPConnect create/start and TokenStore API: https://github.com/wppconnect-team/wppconnect/blob/master/docs/getting-started/creating-client.md and https://wppconnect.io/wppconnect/interfaces/tokenStore.TokenStore.html
  - open-wa v5 session import/export and custom key: https://openwa.dev/docs/upgrading/migrating-to-v5 and https://openwa.dev/docs/sessions/session-events
- This is still not a live WhatsApp integration test. Real QR/code pairing, message send/receive, reconnect and browser shutdown remain unverified. No Chromium package was added to production and the feature flag remains off.

## Remaining integration gates
- Complete the pinned real-package API smoke job and inspect any package entrypoint/API mismatch before considering stage 7 complete.
- Verify all three adapters against pinned package versions and their real runtime APIs, including event names, QR payloads, pairing-code delivery, disconnect events, send-text methods and clean shutdown.
- Verify durable, encrypted, per-tenant session save/restore against real package behavior for all browser adapters; open-wa v5 compact sessions are now scaffolded but still need a real package acceptance test.
- Assess browser runtime, license, memory and session lifecycle before adding Chromium. The current Render service is on the Free plan; do not enable multiple browser engines there without confirming that the service can support them.
- Test QR, text pairing, connection loss, engine transition, logout, message handling and per-tenant isolation with a dedicated test account.
- Confirm the existing Commit/QR/text/Status UI and session persistence work end to end.
- Keep the feature flag off until all adapters and manual tests pass. Merge and deploy only after the complete failover path is verified.

No automatic multi-engine failover is enabled in the live app by this branch. The three browser adapter modules remain isolated and unregistered until the remaining gates pass.


## Stage 6 — Supabase persistence and deletion semantics
- Inspected the live Supabase project without changing its schema or data. The project is ACTIVE_HEALTHY; all three DAFZZ tables have RLS enabled.
- Verified the session-table policies restrict reads and writes to user_id = auth.uid(). anon has no table privileges; authenticated has the required CRUD privileges, with RLS still enforcing tenant ownership.
- Confirmed the session table currently contains no rows. No existing session was modified or deleted.
- Checked recent Postgres logs for session-table permission/RLS errors; none were returned in the inspected window.
- Found and fixed a persistence edge case: browser adapters signal removal with saveSession(null), which previously could store an encrypted null payload instead of deleting the engine-specific row. The manager now routes null payloads through an explicit deleteSession(tenantId, sessionKey) callback; the tenant composition binds that callback to deletePlatformSession for the same authenticated user and engine key.
- Added a regression test proving a null payload deletes only that tenant's engine-specific session slot, while non-null payloads still use the encrypted save callback.
- GitHub Actions for the latest fix commit passed: WhatsApp adapter workflow run #91 (syntax checks + unit tests) and tenant isolation workflow run #77 (npm check + tenant isolation test). Both jobs completed successfully.
- No SQL migration, table grant change, RLS change, key rotation, or production deploy was performed.
