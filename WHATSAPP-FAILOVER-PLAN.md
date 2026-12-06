# WhatsApp engine failover — isolated rollout

## Production boundary
This branch is based on the restored production main commit. It does not import or change `connectors.js`, does not alter the existing Baileys auth directory, and does not add browser/Chromium dependencies. No adapter is enabled in production by this work.

## Engine order
1. `baileys` — adapter foundation and existing engine family.
2. `whatsapp-web.js` — independent project, pending runtime and memory assessment.
3. `wppconnect` — independent project, pending runtime and memory assessment.
4. `open-wa` — independent project, pending runtime and memory assessment.

Only one adapter may own a tenant's WhatsApp connection. Each engine uses a distinct encrypted session key. Missing adapters are skipped, not simulated as connected.

## Stage 2 contents
- Library-agnostic manager with serialized start/stop, per-engine session keys, pending-link state, and lifecycle-triggered failover.
- Baileys adapter uses its own per-tenant directory under `whatsapp-engine-sessions/baileys`; it does not read or remove the legacy `whatsapp-auth` directory.
- QR mode exposes QR data after the library event; text pairing is requested only after the WebSocket is open and only for an explicit phone number.
- Adapter returns `pending: true` while waiting for user linking; it never reports connected before Baileys emits `connection: open`.
- Handler bridge routes incoming private messages, group commands/moderation callbacks, and participant notices through the existing bot/group handlers by dependency injection.
- Added a tenant-scoped composition harness that connects the manager, adapter, encrypted platform-session callbacks, and handler bridge. It is deliberately not imported into the production connector.
- Mocked tests cover QR, pairing code, connection lifecycle, private-message routing, group handler callbacks, and stop-before-start failover.

## Remaining integration gates
- Wire the bridge and manager into the connector under a feature flag in a separate PR, with no legacy session migration.
- Validate with a dedicated test account and ensure the existing Commit/QR/text/status UI receives the expected state.
- Implement each independent browser-based adapter only after checking Render memory, runtime, license and session lifecycle. Do not add Chromium to the Free service without a resource plan.
- Keep production on its current connector until all tests and a manual test-account run pass.
- Run the composition harness against a dedicated test account before creating any production connector integration PR.

No automatic failover is enabled in the live app by this branch.
