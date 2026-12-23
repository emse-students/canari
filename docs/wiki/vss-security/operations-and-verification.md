# VSS security model - operations and how to verify

Part of [the VSS security model](../vss-security-model.md).

## Operational procedures

| Situation | Procedure | Source |
| --- | --- | --- |
| **Create a scheme** | An administrator creates it in the admin platform page, naming the root; the root signs the genesis on her phone behind biometrics; the root coopts a second referent face to face; the fingerprint is read on the root's phone and compared digit for digit with what the tool prints from the served chain; only then is the pin written, released through a pre-release and a stable, and the scheme announced. The full ordered runbook with who does each step is **decided, not yet shipped: #5225** (`docs/wiki/vss-first-scheme.md` on branch `feat/vss-first-scheme`) | [vss-referents-space](../vss-referents-space.md), [vss-dossiers](../protocols/vss-dossiers.md#the-referent-chain) |
| **A referent joins** | Cooptation face to face by any referent in post, then confirmation by the root (confirmed referents count for strong acts). The newcomer receives every past dossier through the handover walk, except where excluded; the depositor sees "X joined" and may exclude | [vss-referent-devices](../protocols/vss-referent-devices.md) |
| **A referent loses a phone** | A second phone of the same referent removes the lost one. With no second phone, the root alone, or a second confirmed referent proposing and approving, adds the new device; BOTH signers scan its card. No back door, no escrow | [vss-dossiers](../protocols/vss-dossiers.md#the-referent-chain) |
| **A referent leaves** | `leave` (any referent but the root), or `remove-referents` (strong act). Every dossier is rekeyed before anything is written; the removed phone is told and wipes its key and memory. What they read cannot be taken back | [vss-reporting](../vss-reporting.md#handover---per-dossier-in-one-gesture) |
| **The root leaves** | The root signs its successor first (`succeed-root`), or two confirmed referents do. With the root gone and fewer than two confirmed referents the chain cannot be repaired from inside: a NEW scheme and pin is the recovery | [vss-dossiers](../protocols/vss-dossiers.md#the-referent-chain) |
| **A root key is stolen** | A new scheme and a new pin (the pin names the genesis); the checkpoint in each release is what lets an app choose the right branch | same |
| **Raise a checkpoint** | A normal pull request with a larger `--length`; the tool refuses a shorter one or another genesis (#5225) | runbook, #5225 |
| **Close the scheme at once** | Set `VSS_ENABLED` back to `false` in `infrastructure/deploy/env-manifest.tsv`; every route is then a 404. Nothing is deleted | [mechanisms](mechanisms.md#deploy-switch-and-host-guard) |
| **A server restored from backup** | A phone that finds entries the server lacks hands them back once (`restore` routes); only a persistent loss is shown | [vss-referents-space](../vss-referents-space.md) |
| **Incident response** | A breach of the server reveals no testimony (ciphertext only); what an operator must still establish is the metadata exposure listed in [the data inventory](data-inventory.md). General procedure: [breach procedure](../compliance/breach-procedure.md); a vulnerability is reported privately per `SECURITY.md`. A suspected trapped build or a stolen device is handled by removing the device (above) and, for a stolen root, a new scheme | [breach-procedure](../compliance/breach-procedure.md) |
| **Data subject requests** | The depositor erases from the follow-up page with the code (deferred, cancellable); an export needs their consent | [data-subject-requests](../compliance/data-subject-requests.md) |

Gaps in the procedures, said plainly: there is no written incident playbook specific to VSS beyond the table
above, and the pending request to exempt these paths from the hosting layer's access log is the first step before any real
scheme (see the model page).

## How to verify

An auditor with the repository can re-run every claim. The tests below are the ones that hold each property;
the property is false if its test fails. Two implementations of the rules (the core and the server) are kept
equal by shared fixture files that Rust writes and both suites read.

Commands (from the repository root, with bun and a Rust toolchain installed; the web suites need the generated
core, `cd frontend && bun run generate`):

```sh
cd frontend/mls-core && cargo test vss                          # the rules, every attack of the reviews
cd apps/social-service && bun run test -- src/vss                # the server's copy, guard, push, sweep
cd frontend && bun run test -- src/lib/vss src/lib/utils/internalPath.test.ts src/lib/utils/appLogRedact.test.ts
bun .github/scripts/tests/access-log-redaction.test.mjs          # nginx writes no line for these routes
cd frontend/src-tauri && cargo test vss                          # the door's decision table
```

**Last run, every command as written, on 2026-12-23** (a Windows workstation): the core 84 passed and 8 ignored; the server 7 suites and 63 tests passed, with 3 suites skipped (the integration specs, `*.integration.spec.ts`, which need a database and run in CI only); the frontend 10 files and 356 tests; the Tauri door 8 tests; the nginx redaction test printed its success line. Not run here: the server integration specs.

| Property | Test (path) |
| --- | --- |
| Chain rules: authority, strong acts, one-use proposals, consent, dead keys, strict signatures | `frontend/mls-core/src/vss/tests.rs`, `vectors.rs`, fixtures `vss-vectors.txt`, `vss-dead-keys.txt` |
| The pin refuses another genesis, a rollback and a fork | `tests.rs` `a_pin_refuses_another_genesis_a_rollback_and_a_fork` |
| The server judges exactly as the apps | `apps/social-service/src/vss/vss-vectors.spec.ts`, `vss.integration.spec.ts` (`vss-story.txt`) |
| A depositor's whole flow on the built core | `frontend/src/lib/vss/vss.test.ts` against `vss-depositor.json` |
| Referent device keys, cards, memory of a head, `not-anchored` | `mls-core/src/vss/referent_tests.rs`, `frontend/src/lib/vss/referent/referent.test.ts`, `native.test.ts` |
| The door's decision on every keystore answer | `frontend/src-tauri/src/commands/vss.rs` unit tests (`decide`) |
| Hardware binding (biometric, Keystore, Keychain) | NO automated test can prove it: the bench reading of 2026-12-19, [vss-referents-space](../vss-referents-space.md#bench-reading-2026-12-19) |
| Life cycle, retention arithmetic, erase delay, consent and export | `mls-core/src/vss/life_tests.rs`, `life_vectors.rs`, `vss-life.spec.ts`, `vss-life.integration.spec.ts`, `frontend/src/lib/vss/lifecycle.test.ts`, `exportPdf.test.ts` |
| The sweep deletes only by allowlist | `vss-life.spec.ts` (`deletableIn`) |
| Private notes never reach the depositor | `mls-core/src/vss/notes_tests.rs`, `vss-notes.integration.spec.ts` |
| Attachment rules and the cap | `vss-blobs.spec.ts`, `frontend/src/lib/vss/attachments.test.ts` |
| Server size shares per log | `vss-room.spec.ts` |
| A restored server is handed back what it lost | `vss-restore.spec.ts` |
| Push carries no content, sent after commit, referents only | `apps/social-service/src/push/push-content.spec.ts`, `vss-activity.spec.ts` |
| The switch and the canonical host | `vss-enabled.guard.spec.ts` |
| Nginx writes no line, no hashed chunk, no referer for these routes | `.github/scripts/tests/access-log-redaction.test.mjs` |
| The app log hides every `/vss` path | `frontend/src/lib/utils/appLogRedact.test.ts` |
| The depositor's pages ask nobody who they are | `frontend/src/lib/utils/internalPath.test.ts` (`isReportingPath`) |
| Wording of every refusal | `frontend/src/lib/vss/wording.test.ts` |

Read the code instead of trusting a page: the rules are `frontend/mls-core/src/vss/chain.rs` and `dossier.rs`;
the server's copy is `apps/social-service/src/vss/vss-chain.ts` and `vss-dossier.ts`.

**Mutation evidence** (a test that fails without the rule) is a repository rule; for a given property the
auditor can disable the rule in the named file and confirm the named test fails.

**Owed, in decided pull requests**: #5224 lists ten tests that would prove the PC design (a web device signs
nothing, the anchor mailbox, wrap at rest, close on leave); none exists yet because nothing is built.
