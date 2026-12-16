# The anti-cheat trap announces itself, and that is accepted (owner, 2026-12-16)

The ranked grid can hide a trap that a cheating solver steps on (`springTrap`); the loss screen then says "Bah alors ?"
and earns a secret achievement. The owner wants both. The phone declares it (`loss_note`, after the loss screen is
shown) because the server never receives a lost game.

**The trade-off, written down.** A cheater, or anyone reading the client, learns that the trap fired: the screen and the
banner say so. The trap code is readable in the client anyway (the app is open source and shipped as JavaScript), so the
secrecy of the mechanism was never the protection; what stops a cheat is the replay and the pace verdicts on the server,
which this changes nothing about. What is NOT given away: the achievement id (the wire event is the neutral
`loss_note`, the client names no secret id, and the name and art come from the server only once earned), and the
server-side verdicts.

**What it costs.** A cheater who sees the trap fired may adapt the next run. Accepted: a cheat is judged by the
replay, not by the trap, and an adapted cheat still faces the odds and the pace verdicts.

**Announcement.** The normal earned-secret banner (the answer of the declare carries the server's label and art), at the
end of the game, never mid-game.

**Charter.** Principle 2 (the essential is never lost: the verdict on a win is the server's, not this badge), principle
7 (simplicity), [principes](../../../principes.md).
