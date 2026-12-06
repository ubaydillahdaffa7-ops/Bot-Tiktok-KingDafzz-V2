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



## Stage 8 — automated failover safety checks (passed; live acceptance deferred)
- Latest branch head `6144fbe922b00fddb3d294351b4435c9b1b5e326` passed both required GitHub Actions workflows:
  - Failover adapter workflow run #47594721030: syntax checks, unit tests, installation of the pinned browser packages, and real package entrypoint/API smoke checks all completed successfully.
  - Tenant-isolation workflow run #47594721111: completed successfully.
- The manager now deduplicates concurrent disconnect notifications through a shared failover promise. The active engine is stopped before a backup start is attempted, and duplicate disconnect events do not start multiple backups.
- The whatsapp-web.js, WPPConnect, and open-wa adapters now reuse an already-pending QR/link attempt rather than creating a second client/session when start is called again.
- Added regression coverage for duplicate disconnects, serialized stop-before-start behavior, and reuse of pending link attempts across all three browser adapters.
- The initial Stage 8 CI run exposed a test-harness timing race while waiting for WPPConnect's asynchronous create callback. The test was corrected to wait for the callback; the latest run above passed.
- This completes the automated safety portion only. No real browser was launched and no WhatsApp account was linked. As requested, QR/code pairing, real message send/receive, reconnect and logout acceptance will be performed by the user after the eventual deployment.

## Stage 9 — Render hosting feasibility and production boundary (assessment complete; hosting gate blocked)
- Inspected the actual Render service configuration: service `Bot-Tiktok-KingDafzz-V2`, Singapore region, Docker runtime, Node 20 Alpine image, and Free compute plan. The service is configured to deploy from `main`, not the feature branch.
- Render's current official Free-plan documentation states: 512 MB RAM, 0.1 CPU, automatic spin-down after 15 minutes without inbound traffic, ephemeral local filesystem, and no persistent disks. Free services may also restart. Sources: https://render.com/docs/free and https://render.com/docs/compute-plans.
- The current Dockerfile uses `node:20-alpine`; it does not install Chromium or browser OS libraries. The production `package.json` does not include whatsapp-web.js, WPPConnect, or open-wa. Those packages are installed only inside the isolated CI runner for API smoke tests.
- Therefore, the current Free service cannot be treated as a verified or safe host for the three browser-automation engines. Their Chromium/browser process, OS dependencies, and memory requirements have not been measured on this service. Do not add browser dependencies, register those engines, or turn on `WHATSAPP_ENGINE_MANAGER_ENABLED` on the current Free service.
- The existing encrypted Supabase tenant store is the intended durable session store; local browser profiles must not be treated as durable on Render Free. Browser engines still need a real runtime acceptance test and resource measurement before a production hosting decision.
- Safe hosting choices for the final stage: keep the current service unchanged and defer browser-engine activation, or move the browser runtime to a separately provisioned host with sufficient memory and durable storage. Any paid resource/plan change requires the user's explicit approval; none was made.
- No Render environment variable, plan, disk, deploy, Supabase schema/RLS, or production session was changed during this assessment.

## Remaining integration gates
- Stage 7 package API smoke and Stage 8 automated safety workflows have passed on the latest branch head.
- Verify all three adapters against pinned package versions and their real runtime APIs, including event names, QR payloads, pairing-code delivery, disconnect events, send-text methods and clean shutdown.
- Verify durable, encrypted, per-tenant session save/restore against real package behavior for all browser adapters; open-wa v5 compact sessions are now scaffolded but still need a real package acceptance test.
- Resolve the Stage 9 hosting gate: the current Render Free service is not an approved/verified runtime for browser engines (512 MB RAM, 0.1 CPU, ephemeral filesystem, no persistent disk). Obtain explicit approval before any paid hosting change.
- After a suitable deployment is available, user will perform the live WhatsApp QR/text pairing, message, reconnect, engine transition and logout acceptance tests.
- Confirm the existing Commit/QR/text/Status UI and session persistence work end to end.
- Keep the feature flag off and keep browser adapters unregistered until hosting is approved and the user's post-deploy live acceptance tests pass. Do not silently upgrade or incur costs.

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
