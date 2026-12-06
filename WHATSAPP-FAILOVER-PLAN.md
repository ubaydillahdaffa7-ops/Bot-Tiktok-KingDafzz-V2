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
