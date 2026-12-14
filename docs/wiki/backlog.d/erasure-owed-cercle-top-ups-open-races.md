## P2 - Erasure of owed Le Cercle top-ups: four windows still open

target: 1.10.3

Re-filed from the closed entry "an erased account's owed top-ups are stranded under `[deleted]`" (its
core is fixed: owed rows are delivered before an erasure that names no successor, and a row still owed
is kept under the id with `erasedAt` set and anonymised by the send that settles it, see
[account-erasure](../account-erasure.md)). Four windows around the Alumni merge's successor (D52) stay
open, recorded from the review of #4271:

- **A send already in flight when the duplicate's erasure moves the rows** goes out under the
  duplicate's id. Whether that money reaches the target depends on Le Cercle: a CREDIT lands on the
  duplicate's Le Cercle account, and only its D53 transfer (Le Cercle !45), in an order this side
  does not prove, carries it; a PARK under the duplicate's id is answered by payment intent on
  Canari's next re-send, which names the target. What closes it: Le Cercle's test that a credit or
  park landing under a merged-away subject, before or after its transfer, ends on the target's balance.
- **The target's erasure committing while the duplicate's social call carries `?successor=<target>`**
  moves the owed rows onto the target's id after the target's own social pass may have run: they then
  wait for the target's final settlement, or stay under an erased person's id if that pass ran first
  (the `erasedAt` close then never fires for them: the test is that a moved row of an erased target is
  closed too).
- **A restore replay** (`replayAfterRestore`) re-erases without the successor: the journal export
  carries none, so a duplicate's owed rows the backup brought back are anonymised, not moved.
- **A release that deploys core-service before social-service**: while the new core sends
  `?successor=` and the old social ignores it, a merge's erasure fails loudly (`SUCCESSOR_NOT_APPLIED`),
  but the top-ups were already anonymised by then. Either the release deploys social before core, or
  the old social refuses an unknown parameter; the test is a contract test that an unknown erasure
  parameter is refused.
