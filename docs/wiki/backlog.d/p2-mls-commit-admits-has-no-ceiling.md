## P2 - the MLS commit has no ceiling on `admits`, `removes` or `excludeDeviceIds`

target: 1.10.2

`POST /api/mls/commit` (`ValidateCommitBody`, `messaging.service.ts`) accepts these three lists with no
upper bound, and since the packed envelope ([json-body-leaf-budget](../frontend/json-body-leaf-budget.md#the-packed-envelope))
the edge WAF's 1000-leaf wall no longer bounds them either: only the route's policy caps in
`apps/chat-delivery-service/src/packed-routes.ts` (20000 leaves, 4 MB of packed text, chosen and not
derived) and the 10 MB body parser do. Derive a real ceiling from the largest group the product
allows, enforce it in the gate (a 400 with a code, logged), and replace the policy numbers by it.
Test: a commit over the ceiling is refused by the gate and by the packed-routes cap alike.
