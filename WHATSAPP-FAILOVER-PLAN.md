# WhatsApp engine failover — staged rollout

## Safety boundary

This branch adds only an isolated engine-manager foundation. It is intentionally
not imported by `connectors.js`, does not alter existing Baileys startup, and
does not change user data, bot configuration, Supabase schema, or existing
`baileys-auth` sessions. Production remains on the current Baileys connector.

## Engine order

1. `baileys` — current connector; adapter integration still required.
2. `whatsapp-web.js` — independent project.
3. `wppconnect` — independent project.
4. `open-wa` — independent project.

An engine is eligible only after its adapter is implemented and its runtime,
license, session persistence, message handling, QR/pairing, and stop behavior
have passed tests. Missing adapters are explicitly skipped; no placeholder
adapter may claim to be connected.

## Isolation contract

Each adapter receives its own session key:
- `whatsapp:baileys:auth`
- `whatsapp:whatsapp-web.js:auth`
- `whatsapp:wppconnect:auth`
- `whatsapp:open-wa:auth`

These keys are separate from the existing legacy `whatsapp/baileys-auth`
snapshot. Migration or deletion of the legacy session is not performed.

## Single-active-engine rule

The manager stops the active adapter before starting another. A start result
must explicitly report `connected: true`; otherwise the adapter is stopped and
the next eligible engine is tried. Owner notification is sent only after a
replacement engine confirms it is connected.

## Next implementation gates

1. Implement and test a Baileys adapter around the existing socket lifecycle.
2. Implement one independent adapter at a time; assess Chromium memory/runtime
   requirements before adding browser-based engines to Render Free.
3. Add per-engine QR/code UI and status reporting without changing current UI
   until server-side tests pass.
4. Run integration tests with a dedicated test account, then review and merge.

Do not enable automatic production failover until all four adapters exist and
the tests prove single-session ownership and clean shutdown.

## Stage 2 — Baileys adapter foundation

Implemented in this branch:
- Added `whatsapp-engines/baileys-adapter.js` as an adapter isolated from the legacy connector.
- Its auth directory is namespaced by engine and a one-way SHA-256 tenant directory, separate from the existing `whatsapp-auth` directory.
- It restores/saves only its own session snapshot, forwards connection and message events through callbacks, and exposes text sending only while connected.
- Added mocked lifecycle tests for restoring a session, successful connection/send/stop, and connection timeout.
- Added a GitHub Actions workflow for syntax and unit checks. The first run exposed a workflow setup issue (the repository has no npm lockfile); the cache setting was removed. The corrected run has not yet been confirmed.

Not yet done:
- This adapter is not registered in the live manager and is not imported by `connectors.js`.
- It does not yet handle the existing QR/pairing UI or the current group-command dispatcher. Those require an explicit bridge and integration tests.
- No production session has been copied, migrated, or deleted. Render has not been deployed from this branch.

The next gate is to get CI green, then connect the adapter to the existing message/group handlers in a test-only integration without touching the live Baileys path.
