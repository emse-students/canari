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

### Reproduction to take next

Three browser seats (owner, peer, third): the owner re-adds the third, and the peer dials a group
call in the seconds after the commit; read `bun tools/cross-client-harness/srvlog.mjs --since 10m --raw`
for `SEALED_BEFORE_ADMISSION` / `TRANSPORT_SKIPPED_OFFLINE` naming the third seat's device. If it is
hypothesis 1, the fix belongs in the caller (apply pending commits for the group before sealing a
call signal, a deterministic step and not a delay), with a test that dials after an unapplied commit.
