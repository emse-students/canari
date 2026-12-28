# key-package-kind-census

Read-only count of the KeyPackages the delivery service still serves whose leaf capabilities lack
the conversation-kind type 0xF1CA. A measured ZERO is one of the three conditions that lift
`CONVERSATION_KIND_MARKER_OPEN` ([legacy-compatibility](../../docs/wiki/legacy-compatibility.md#2026-12-26---groups-marked-with-the-conversation-kind-are-held-back-until-every-client-advertises-the-capability),
[design](../../docs/wiki/backlog.d/dm-marker-signed-in-the-group-context.md)).

Run by whoever holds read-only access to the delivery-service database, from this directory:

```sh
set -o pipefail
psql -q -v ON_ERROR_STOP=1 -At -F "$(printf '\t')" -f served-packages.sql | bun census.mjs
```

- `-q` keeps the `BEGIN`/`ROLLBACK` tags out of the stream; `ON_ERROR_STOP` and `pipefail` make a
  failing statement fail the whole command instead of a short stream.
- The SQL ends each kind with a trailer `#count<TAB><kind><TAB><N>` counted by the database.
  `census.mjs` REQUIRES both trailers and that each equals the rows it parsed; a missing trailer or a
  mismatch is `NOT ZERO`, so an incomplete stream can never read as a zero.
- Output: `one_time:` and `fallback:` lines (served, lists, lacks, unreadable), `malformed_lines`,
  `trailer_problems`, then `ZERO` or `NOT ZERO`. Exit 0 = zero, 1 = not zero, 2 = no input.
- The input holds public key packages naming users: keep it in the pipe, never in a file or a chat.
- Test: `bun test tools/key-package-kind-census` (real packages minted by mls-core).
