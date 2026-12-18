/**
 * WHO ELSE HOLDS A SEAT IN THIS CALL'S ROOM, as the relay (`apps/call-service`) says it - never as
 * this device's peer connections say it. A leg that failed to connect, or one still negotiating,
 * is not a participant gone: the relay's seat is the fact, and its frames are the only source.
 *
 * - `Joined { others }` seats this device and states how many seats OTHER users hold, an away seat
 *   counted (it may resume). Those seats are then named one by one by the `PeerAway` / `PeerReady`
 *   frames the relay sends right behind the `Joined`, on the same socket, so until each is named it
 *   is counted as `unnamed` - the count never dips below the truth between two frames.
 * - `PeerReady` / `PeerAway { peer }` names a seat; `PeerLeft { peer }` frees one.
 *
 * A group call reads it twice (gate of the `group_calls_mode` flip, 2026-11-16): an ANSWER told
 * `others: 0` joined a room every other participant already left, and a hangup that leaves the room
 * empty says so (`roomEmpty`), which stops the ring of a member still rung for it. A relay older
 * than the count says nothing (`statedAtJoin === null`): nothing is inferred from its silence.
 */
export class CallRoomOccupancy {
  private seated = false;
  private others = new Set<string>();
  private unnamed = 0;
  private stated: number | null = null;

  /** @param onChange called after every change of who holds a seat, so a view can follow it. */
  constructor(private readonly onChange: () => void = () => {}) {}

  /** This device's `Joined` (a first join or a resume): `others` as the relay stated it, if it did. */
  joined(others: number | undefined): void {
    this.seated = true;
    this.others.clear();
    this.stated = typeof others === 'number' ? others : null;
    this.unnamed = this.stated ?? 0;
    this.onChange();
  }

  /**
   * A roster read of the Cloudflare relay stated `others` seats of other users NOW (it has no
   * `Peer*` frames, so no seat is ever named): the count follows the read, `statedAtJoin` stays the
   * join's own answer.
   */
  restated(others: number): void {
    this.others.clear();
    this.unnamed = Math.max(0, others);
    this.onChange();
  }

  /** `PeerReady` / `PeerAway` named the seat of `user` (lowercased by the caller). */
  named(user: string): void {
    if (this.others.has(user)) return;
    this.others.add(user);
    if (this.unnamed > 0) this.unnamed -= 1;
    this.onChange();
  }

  /** `PeerLeft` freed the seat of `user`. */
  left(user: string): void {
    if (this.others.delete(user)) {
      this.onChange();
      return;
    }
    // A seat the stated count promised but no `PeerReady` / `PeerAway` ever named (the relay skips
    // the pairing frame when one side left first): its departure frees the count, or `unnamed`
    // would hold the room occupied for good.
    if (this.unnamed > 0) this.unnamed -= 1;
    this.onChange();
  }

  /** The seats other users hold now, as far as the relay has said. */
  get count(): number {
    return this.others.size + this.unnamed;
  }

  /**
   * The `others` of the LAST `Joined` - a resume's included, which overwrites it - or null when this
   * device is not seated or the relay is older than the count. Read once, right after the first
   * join, by the answer's empty-room check.
   */
  get statedAtJoin(): number | null {
    return this.stated;
  }

  /** This device holds a seat and no other user does: leaving it leaves the room empty. */
  get leavesEmpty(): boolean {
    return this.seated && this.count === 0;
  }

  /** The call is over: nothing is seated any more. */
  reset(): void {
    this.seated = false;
    this.others.clear();
    this.unnamed = 0;
    this.stated = null;
    this.onChange();
  }
}
