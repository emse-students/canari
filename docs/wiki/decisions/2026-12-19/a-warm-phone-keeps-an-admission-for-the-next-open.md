# A warm phone does not admit a stranded new device in the background: it keeps the request for the next open

**Owner, 2026-12-19**, asked whether a phone already opened that day (its app still running in the
background) should admit a stranded new device in the background: *"À la prochaine ouverture, c'est OK"*.

- **Refused: staging the Add on the warm process's live manager.** The rule "only a COLD process stages
  or settles an Add" stays: a stage written under a live manager is persisted over at the manager's resume
  (`LiveAhead`), and moving that rule is an MLS ownership change nobody asked for.
- **Kept: the request is never lost.** A `welcome_request_pending` wake that a warm process refuses, or
  whose add lock or key package could not be fetched because the server was never reached, is HELD as an
  envelope wake and replayed by an event, so the admission completes at the next open of the app or in the
  first process that is not warm ([AdmissionHold](../../services/chat-delivery-mls-background-welcome.md#a-request-that-could-not-run-is-kept-never-dropped-2026-12-19)).

**Charter.** Principle 2, *L'essentiel ne se perd pas* ([principes](../../../principes.md)): a new device
silent in its groups is an essential that is late, and a request the phone drops without a trace is one
that is lost. The cost accepted by the owner is the delay, never the loss.

What stays open ([the entry](../../backlog.d/mls-background-admission-of-a-stranded-new-device.md)): the
stale base (an `epoch_mismatch` from a state the group left) and the pace of a burst of 42, for `1.12.2`.
