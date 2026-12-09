## P2 - four JSON bodies can still exceed the edge WAF's 1000-leaf wall: the MLS commit lists, the forms, the calendar month, the availability read

target: 1.10.1

_2026-12-09: filed by the audit in [json-body-leaf-budget](../frontend/json-body-leaf-budget.md). The guard in `trackedFetch` turns each into a typed, logged refusal; none is packed yet._

- MLS commit `admits`, `excludeDeviceIds`, `removes`: a very large group commit. Needs a packed form (a text field) AND a server change, so the server ships first.
- Forms definitions and answers (`forms/api.ts`): a long form can pass the budget; pack the answers or cap the field count. The member calls go through `apiFetch` and the three public guest calls call the guard directly, so each is already a typed, logged refusal.
- Calendar month project and bookings availability: lists of slots; chunk or pack.
- Optionally chunk the skipped-report in `mlsDeliveryApi.ts`.

Done when each endpoint has a boundary test (1000 passes, 1001 is split or packed) and this file is deleted.
