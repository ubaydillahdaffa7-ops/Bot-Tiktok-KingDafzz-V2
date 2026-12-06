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
- CI result for the current integration commit: 14 tests passed, 0 failed.

## Remaining integration gates
- Implement and verify the three independent browser-based adapters. They must be genuinely separate projects, not forks or version variants of the same Baileys library.
- Assess browser runtime, license, memory and session lifecycle before adding Chromium. The current Render service is on the Free plan; do not enable multiple browser engines there without confirming that the service can support them.
- Test QR, text pairing, connection loss, engine transition, logout, message handling and per-tenant isolation with a dedicated test account.
- Confirm the existing Commit/QR/text/Status UI and session persistence work end to end.
- Keep the feature flag off until all adapters and manual tests pass. Merge and deploy only after the complete failover path is verified.

No automatic multi-engine failover is enabled in the live app by this branch.
