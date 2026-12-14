## P2 - Run the epoch-fork row MULTI-11 once on a build carrying `window.__canariMlsEpochs()`

target: 1.10.3

**Run:** the rig of [tools/cross-client-harness](../../../tools/cross-client-harness/README.md) with W1 and A1 on dev and a build carrying the hook: `bun archive/multi.mjs --only 11` from the harness directory. PASS = both devices `observable` and `clean`; `VACUOUS` means the build has no hook; a `FAIL` names the forked device and its group. The reading is owed (needs the rig and the phone).

Built (2026-12-13): MULTI-11 in `tools/cross-client-harness/archive/multi.mjs`, a read-only row that calls `readEpochForks` on each device (conversations it is not using); its verdict is `epochForkVerdict` in `epochfork.mjs`, pinned by `archive/epochfork-selftest.mjs`; the MULTI phase lists it before MULTI-6 in `checks.mjs`. Background: [cross-client-harness-findings](../cross-client-harness-findings.md#no-row-can-tell-a-healthy-conversation-from-an-epoch-forked-one-2026-08-29). Delete this entry once the row has been run once.
