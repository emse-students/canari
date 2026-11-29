## P1 - The mail relay reserves places for screens before `mail_mode` goes to everyone (review of #4212, lead, 2026-11-29)

target: 1.10.0

**What is wrong.** Since mail lot 4 a web client with new-mail notices on holds TWO relay connections,
its screens' and its watcher's, and the relay cannot tell them apart. `MAX_MAIL_CONNECTIONS` = 400
per process is about 200 such clients; past it an opening Mail tab is refused with 4006 exactly like a
watcher. A watcher is patient (it waits for mail), a screen is a person waiting, so a full relay
fails the person first. Today the cap is only documented and said once per episode at warn
(`PROCESS_FULL` in `mail_relay.rs`, [the relay](../mail-client-transport.md#the-relay)). That is
acceptable while `mail_mode` is on for dev only; it **gates the general rollout** of `mail_mode`,
which ships with [the mail client](the-mail-client-for-the-school-mailbox.md).

**The fix, one of two shapes:**

- **a purpose tag on the upgrade** (`?use=watch`) carried from `MailWatcher` through
  `MailSession.callOver`, the stream opener and `mailRelayUrl`, and a watcher SUB-CAP inside
  `MAX_MAIL_CONNECTIONS` (for example 300 of 400), so at least the rest is always free for screens. A
  client can lie about the tag, but a lie only moves its own watcher into the screens' share, where
  the per-account cap of 8 still holds it;
- **or a per-process watcher budget** decided by the relay alone, if a connection's shape (a
  `WaitSetRequest` cannot be read: the relay is blind) ever offers a signal - it does not today, so
  the tag is the likely shape.

**The gate that closes it:** a relay test in `apps/chat-gateway/src/mail_relay/tests.rs` - once
watchers fill their share, a screen connection is still admitted, and a further watcher is refused
with 4006.

**Open questions:**

- Does chat-gateway run more than one replica? The caps are per PROCESS: with N replicas the real
  ceiling is N x 400 and the reserve is per replica too. Read the deployment before choosing the
  numbers.
- **The trigger is measured, not guessed:** the rate of the `the relay holds its 400 connections in
  all` warn line on dev, once `mail_mode` is on there for real users. A line that never fires on dev
  still does not lift the gate - production has many more clients - but its rate says how much
  headroom the sub-cap needs.
