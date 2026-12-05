## P2 - the native key-package writers export `mls.bin` outside the checkpoint (review of #4375, 2026-12-02)

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

Found by the review of #4375. Two native commands write `mls.bin` on their own:

- `oublier_key_packages`, called by `TauriMlsService.forgetKeyPackages`;
- `generer_key_packages_et_persister`, in `src-tauri/src/commands/mls.rs`.

Neither goes through `persistCheckpoint`. Both export the live manager outside the two rows-before-ratchet
holds (the owed rows, then the buffered rows), and without the staged ledgers. Either may run during a
drain. Two risks follow:

- an advance whose row is only in memory becomes durable (a loss, if a kill follows);
- an advance lands without its seen marks (a re-accusation at the next cold start)
  ([chat](../frontend/modules/chat.md#rows-before-ratchet-the-re-seal-and-the-resume-write-2026-12-02)).

**2026-12-02 (second review of #4375): the KEY race is closed, the holds and ledgers are not.** Both
writers now run in a shared checkpoint turn (`BaseMlsService.inSharedCheckpointTurn`) and read the
device key inside it, so neither can land under the key a re-seal moved away from. What this entry
still owes is the rest: the two rows-before-ratchet holds and the staged ledgers.

**What closing it needs.** Run both writes through the checkpoint body (`checkpointBody`, with a writer
that performs the key-package change and its export in one command, ledgers included), or split them:
the command mutates without writing, and a `persistCheckpoint` follows. Add a test per writer showing it
waits for an owed row and carries the ledgers. **Size: 1 day**, Opus review (native).
