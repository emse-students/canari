import { CallRoomOccupancy } from './callRoomOccupancy';

describe('CallRoomOccupancy - the room as the relay says it', () => {
  it('is not seated, so claims no empty room, before its Joined', () => {
    const room = new CallRoomOccupancy();
    expect(room.leavesEmpty).toBe(false);
    expect(room.count).toBe(0);
    expect(room.statedAtJoin).toBeNull();
  });

  it('a Joined stating nobody else is an empty room', () => {
    const room = new CallRoomOccupancy();
    room.joined(0);
    expect(room.statedAtJoin).toBe(0);
    expect(room.leavesEmpty).toBe(true);
  });

  it('counts the stated seats before their frames name them, so the count never dips below the truth', () => {
    const room = new CallRoomOccupancy();
    room.joined(2);
    expect(room.count).toBe(2);
    room.named('bob');
    expect(room.count).toBe(2);
    room.named('carol');
    expect(room.count).toBe(2);
    // A re-announcement (a resume, a replaced device) names a seat already counted.
    room.named('bob');
    expect(room.count).toBe(2);
    room.left('bob');
    room.left('carol');
    expect(room.leavesEmpty).toBe(true);
  });

  it('a seat the count promised but never named frees the count when it leaves', () => {
    const room = new CallRoomOccupancy();
    room.joined(2);
    room.named('bob');
    // carol left before the relay could pair her: only a PeerLeft ever names her.
    room.left('carol');
    expect(room.count).toBe(1);
    room.left('bob');
    expect(room.leavesEmpty).toBe(true);
    // A departure nobody counted never dips below zero.
    room.left('ghost');
    expect(room.count).toBe(0);
  });

  it('a newcomer after the join adds a seat, and its departure frees it', () => {
    const room = new CallRoomOccupancy();
    room.joined(0);
    room.named('dave');
    expect(room.leavesEmpty).toBe(false);
    room.left('dave');
    expect(room.leavesEmpty).toBe(true);
  });

  it('a relay older than the count states nothing, and its silence is read as no seat stated', () => {
    const room = new CallRoomOccupancy();
    room.joined(undefined);
    expect(room.statedAtJoin).toBeNull();
    room.named('bob');
    expect(room.count).toBe(1);
  });

  it('a resume restates the room from its own Joined', () => {
    const room = new CallRoomOccupancy();
    room.joined(0);
    room.named('bob');
    room.joined(1);
    expect(room.count).toBe(1);
    room.named('bob');
    expect(room.count).toBe(1);
  });

  it('a Cloudflare roster read restates the count, and leaves the answer of the join alone', () => {
    const room = new CallRoomOccupancy();
    room.joined(0);
    room.restated(2);
    expect(room.count).toBe(2);
    expect(room.leavesEmpty).toBe(false);
    expect(room.statedAtJoin).toBe(0);
    room.restated(0);
    expect(room.leavesEmpty).toBe(true);
  });

  it('reset leaves nothing seated', () => {
    const room = new CallRoomOccupancy();
    room.joined(0);
    room.reset();
    expect(room.leavesEmpty).toBe(false);
    expect(room.statedAtJoin).toBeNull();
  });
});
