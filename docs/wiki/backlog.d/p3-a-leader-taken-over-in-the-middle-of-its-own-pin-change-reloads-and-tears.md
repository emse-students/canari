## P3 - A leader taken over in the middle of its own PIN change reloads and tears the change (found 2026-10-18, review of #2058)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Re-read 2026-11-11: unchanged.** The demotion handler (`setTabLeaderDemotedHandler`,
`useChatSession.svelte.ts`) still reloads 50 ms later, and nothing checks a key change in progress.
Another tab's "Take over" makes the changing leader `releaseLeadership`, and the demotion handler (`useChatSession.svelte.ts`) reloads it 50 ms later whatever it is doing; the recovery finishes the move, but it costs a recovery prompt. **Owed**: refuse or defer a takeover while this tab is changing the key (the realm knows it, `RealmHold.changing`), with a two-realm test ([auth](../frontend/modules/auth.md#the-other-tabs-of-the-account)).

**Design established by two reviews of a first attempt (2026-12-13, not shipped: it widened in MLS-critical code).** A marker taken only inside `changePinImpl` covers one path and silently removes the cover every other key-change path has today (`resealAfterResetElsewhereImpl` -> `runResealKeyChange`, the live hardware-key migration, `finishMigrationAtUnlock`, `moveSealedStoresOnly`, the PIN recovery), and a marker that starts before the server is asked lets a tab demoted early still POST `pin-change` and rotate the verifier as a follower. So:

- The marker is taken where the change really runs: `performPinChange`, `moveSealedStoresOnly` and `holdOtherRealmsForKeyChange` each register a token; nesting is safe because every call has its own token.
- Waiters are per change token, with a snapshot of the tokens active when they begin to wait (a change that starts later does not hold them).
- The outer window re-checks `thisTabMayChangeDeviceKey` right before the `pin-change` POST and refuses cleanly if the tab was demoted meanwhile.
- The residual case (a follower refused after the server took the new PIN) still ends in a recovery prompt: safe, no fork.
- The demotion handler waits on the snapshot gate, then reloads. Tests: two realms, a takeover in the early window (derivations) and in the late window (re-seal), and one test per path above.
