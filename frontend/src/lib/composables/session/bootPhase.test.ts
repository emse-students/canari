/**
 * The boot phase machine (design local-ready-boot-design.md 2.1 and 2.2): a phase has an OWNER, a
 * login's own exit drops it only while it owns it, a global exit drops it whoever owns it.
 */
import { createBootPhase } from './bootPhase';

describe('the boot phase machine', () => {
  it('walks signed-out -> localReady -> mlsReady and tells the mirror of each change', () => {
    const seen: string[] = [];
    const phase = createBootPhase((p) => seen.push(p));
    expect(phase.phase()).toBe('signed-out');
    phase.enterLocalReady(7);
    phase.goLive();
    expect(seen).toEqual(['localReady', 'mlsReady']);
    expect(phase.owner()).toBe(7);
    expect(phase.owns(7)).toBe(true);
    expect(phase.owns(8)).toBe(false);
  });

  it("a login's own exit drops localReady only while it owns it", () => {
    const phase = createBootPhase();
    phase.enterLocalReady(1);
    phase.enterLocalReady(2);
    // Login 1 was overtaken by login 2: its exit leaves the phase alone.
    expect(phase.dropLocalReadyOf(1)).toBe(false);
    expect(phase.phase()).toBe('localReady');
    expect(phase.dropLocalReadyOf(2)).toBe(true);
    expect(phase.phase()).toBe('signed-out');
    expect(phase.owner()).toBeNull();
  });

  it("a login's own exit never lowers a live session (that is the flag's global write)", () => {
    const phase = createBootPhase();
    phase.enterLocalReady(1);
    phase.goLive();
    expect(phase.dropLocalReadyOf(1)).toBe(false);
    expect(phase.phase()).toBe('mlsReady');
  });

  it('a global exit drops either phase whoever owned it, and leaves no owner for a stale login', () => {
    const phase = createBootPhase();
    phase.enterLocalReady(1);
    phase.dropAll();
    expect(phase.phase()).toBe('signed-out');
    expect(phase.owns(1)).toBe(false);
    phase.enterLocalReady(2);
    phase.goLive();
    phase.dropAll();
    expect(phase.phase()).toBe('signed-out');
  });
});
