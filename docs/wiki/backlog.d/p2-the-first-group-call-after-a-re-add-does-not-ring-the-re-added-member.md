## P2 - The first group call dialled right after a re-add did not ring the re-added member

target: 1.10.1

Seen on the 1.10.1-alpha.2 readings (dev, 2026-12-10, a sandbox group): a member (web seat) was
removed then re-added; a moment later the phone dialled a group call (mesh). The re-added seat never
rang for 120 s (phone: "Appel sans reponse", web: "Appel manque"); a SECOND dial a moment later rang
at once and connected. Not reproduced.

### What is ruled out (read in source and in the dev server log)

- **The server ring is not a cached member list.** `prepareRing` / `admittedMemberIds` read
  `groupMemberRepo` fresh with `ADMITTED_SEAT` on every ring
  (`apps/chat-delivery-service/src/services/calls.service.ts`). Web seats get no push anyway
  (`rang=0/0 devices` in the log): a web seat rings ONLY from the in-app MLS `group_call` invite.
- So the first dial's invite reached the re-added seat as an MLS frame or not at all. The log shows
  no `SEALED_BEFORE_ADMISSION` in the 10 h window, but the dial itself was not located in it (the
  window held four group rings, none confirmed as this one), so this is not yet a negative proof.

### Hypotheses, in the order to test them

1. **The caller sealed the invite one epoch behind the re-add commit.** `CallService.startCall`
   sends the invite with `sendMlsNotification` (a TRANSPORT frame, online devices only) and has no
   step that applies pending commits first. A frame sealed at the old epoch is withheld from a seat
   admitted at the new one (`sealedBeforeAdmission`, "the ordinary race of a send crossing a join"),
   or cannot be opened by it. The hangup, sealed later, opens: that is the "Appel manque" row. The
   second dial, after the phone applied the commit, rang. This fits every observation.
2. The re-added seat was not online when the invite left (`TRANSPORT_SKIPPED_OFFLINE`): transport
   frames queue nothing, so one missed invite is simply lost.
3. The callee gate in `CallService.handleCallSignal` refused it: `callsAllowed(groupId)` is read from
   memory and never awaited, and the conversation row of a re-added group is re-created.

### Reproduction taken on dev (2026-12-10, three browser seats, one sandbox group)

Setup: a creator seat removes the third seat then re-adds it; the peer (and, in a second ordering,
the creator itself) dials a group call at once. Server logs read with `srvlog.mjs --since ... --raw`,
the dialler's and the third seat's consoles dumped per run.

| Dial moment | Dialler | Rang |
| --- | --- | --- |
| 0 ms after the add dialog returns (the commit is NOT yet on the server) | peer | 8 of 16 (5/8 and 3/8) |
| after the third seat logged `[WELCOME] Group ... ready` | peer | 8 of 8 |
| after the third seat logged `[WELCOME] Group ... ready` | creator | 6 of 6 |

- **Hypothesis 1 is refuted for a published commit**: every dial that started after the add commit
  was published rang, in 1.1 to 1.8 s, and no `SEALED_BEFORE_ADMISSION` was logged in any of the 30 runs.
- **What fails is a dial that crosses the add itself.** The add dialog returns about 2.5 s BEFORE the
  commit reaches the server; in the failing runs the dialler's invite left (`[SEND] START`) a few
  hundred ms before the add `[COMMIT] START baseEpoch=23`, so it was sealed at epoch 23, when the third
  seat was not a member yet: it was never a recipient (no `SEALED_BEFORE_ADMISSION` either), and its
  own console shows the Welcome arriving 0.4 s after the invite left. Nothing is lost that was owed:
  a call dialled before a member exists does not ring that member, and a seat admitted while a call is
  already ringing is not told about it (a design question, not a defect of the dialling path).
- **Hypothesis 2 is refuted** (the third seat was online, `realtime=3` on every invite send);
  **hypothesis 3 is refuted** (the re-created conversation row rang in 14 of 14 gated runs).
- **Not reproduced and still owed**: a dialler that is genuinely BEHIND the commit (a phone in the
  background or catching up when the commit is published). A web dialler applies the commit during the
  1 to 2 s the call setup takes before the invite is sealed. Reading: take a phone as the dialler,
  background it across the re-add, dial the moment it is foregrounded, and read the server log for
  `SEALED_BEFORE_ADMISSION` naming the re-added seat. If that shows the line, the fix belongs in the
  caller (apply pending commits for the group before sealing a call signal, a deterministic step and
  not a delay), with a test that dials after an unapplied commit.
