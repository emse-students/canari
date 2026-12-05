/**
 * WHO MAY WRITE THE MLS STATE AT THE SAME TIME, AND UNDER WHICH KEY (review of #4375).
 *
 * Checkpoints may overlap each other: each exports the live state under the CURRENT device key, and
 * the platform's version guard (web) or export lock (native) orders their writes. A RE-SEAL under a
 * new key may overlap nothing. A checkpoint that read the old key before the re-seal moved it, and
 * whose write landed after the re-seal's, left `mls.bin` sealed under the OLD key while the vault and
 * the keystore already held the new one - a kill before the next checkpoint opened the recovery at
 * the next launch. So a re-seal takes an EXCLUSIVE turn: it waits for every checkpoint in flight, and
 * every checkpoint asked meanwhile waits for it, then reads the key the re-seal left.
 *
 * THE RE-SEAL ALSO RUNS BOTH ROW HOLDS (the checkpoint body), inside its exclusive turn. That is
 * safe only because the owed marks are FRAME-SCOPED (`RowsOwedLedger`, `rowsOwed.ts`): each ends when its own
 * frame's row is stored or buffered, never on a checkpoint, so a hold the re-seal waits on cannot be
 * waiting for a checkpoint the exclusive turn keeps out. A mark that spanned a checkpoint would
 * deadlock the re-seal against it.
 *
 * Terminates without a clock: a turn ends when its write settled, and no turn waits on a later one -
 * a checkpoint never awaits a re-seal from inside its own turn, and the re-seal runs nothing but its
 * own write inside its turn.
 */
export class CheckpointTurns {
  /** Checkpoints in flight now (shared turns). */
  private inFlight = 0;
  /** The exclusive turn standing or waiting, which every new shared turn waits for. */
  private exclusive: Promise<void> | null = null;
  /** Woken when the last shared turn ends. */
  private sharedDrained: Array<() => void> = [];

  /**
   * A checkpoint's turn: waits while a re-seal stands or waits for its own turn, then returns the
   * release. Re-read after every wake: a second re-seal may have been asked in between.
   */
  async shared(): Promise<() => void> {
    while (this.exclusive) await this.exclusive;
    this.inFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight -= 1;
      if (this.inFlight === 0) for (const wake of this.sharedDrained.splice(0)) wake();
    };
  }

  /**
   * A re-seal's turn: from this call no new checkpoint starts; resolves once every checkpoint in
   * flight settled, with the release. Two re-seals are ordered behind each other.
   */
  async exclusiveTurn(): Promise<() => void> {
    while (this.exclusive) await this.exclusive;
    let end!: () => void;
    this.exclusive = new Promise<void>((resolve) => (end = resolve));
    if (this.inFlight > 0) {
      console.log(
        `[MLS] a re-seal waits for ${this.inFlight} checkpoint(s) in flight to settle under the current key`
      );
      while (this.inFlight > 0) await new Promise<void>((r) => this.sharedDrained.push(r));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.exclusive = null;
      end();
    };
  }
}
