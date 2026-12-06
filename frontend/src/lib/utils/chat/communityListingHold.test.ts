import { createCommunityListingGate, type ListingHoldInput } from './communityListingHold';

/** A cold start: token in hand, a DM landing asked for its route, nothing on screen yet. */
const coldTap: ListingHoldInput = {
  listingMayStart: true,
  landing: 1,
  pendingTarget: 'g1',
  targetIsChannel: false,
  targetDisplayed: false,
  enRoute: true,
  routingRequested: true,
  onTargetRoute: false,
  navigating: true,
};

function run(inputs: ListingHoldInput[]): string[] {
  const gate = createCommunityListingGate();
  return inputs.map((i) => gate.evaluate(i));
}

describe('community listing gate', () => {
  it('holds a DM landing while its route is on its way, then starts once it is displayed', () => {
    expect(
      run([
        coldTap,
        { ...coldTap, enRoute: false, onTargetRoute: true, navigating: false },
        {
          ...coldTap,
          enRoute: false,
          onTargetRoute: true,
          navigating: false,
          targetDisplayed: true,
        },
      ])
    ).toEqual(['hold-announce', 'hold', 'start']);
  });

  it('starts when the reader leaves mid-goto: the landing stays pending, enRoute stays true', () => {
    // Tapped Communities while goto('/chat') was in flight: nothing navigates any more, the page is not
    // the target's, and notifNav.pending is never cleared.
    expect(run([coldTap, { ...coldTap, navigating: false, onTargetRoute: false }])).toEqual([
      'hold-announce',
      'start',
    ]);
  });

  it('starts when the reader leaves the target route after arriving, never displayed', () => {
    expect(
      run([
        { ...coldTap, enRoute: false, onTargetRoute: true, navigating: false },
        { ...coldTap, enRoute: false, onTargetRoute: false, navigating: false },
      ])
    ).toEqual(['hold-announce', 'start']);
  });

  it('starts when a landing that never asked for its route sits on the target route and the reader leaves', () => {
    expect(
      run([
        {
          ...coldTap,
          enRoute: false,
          routingRequested: false,
          onTargetRoute: true,
          navigating: false,
        },
        {
          ...coldTap,
          enRoute: false,
          routingRequested: false,
          onTargetRoute: false,
          navigating: false,
        },
      ])
    ).toEqual(['hold-announce', 'start']);
  });

  it('starts after a sign-out cleared the landing, whatever route the next login lands on', () => {
    const gate = createCommunityListingGate();
    expect(gate.evaluate(coldTap)).toBe('hold-announce');
    // Sign-out: the trigger drops and `notifNav.clear()` empties pending.
    expect(gate.evaluate({ ...coldTap, listingMayStart: false, pendingTarget: null })).toBe('idle');
    expect(
      gate.evaluate({
        ...coldTap,
        landing: 1,
        pendingTarget: null,
        enRoute: false,
        routingRequested: false,
      })
    ).toBe('start');
  });

  it('starts when landingRecovery abandons the target (nothing pending any more)', () => {
    expect(run([coldTap, { ...coldTap, pendingTarget: null, enRoute: false }])).toEqual([
      'hold-announce',
      'start',
    ]);
  });

  it('never holds a salon landing', () => {
    expect(run([{ ...coldTap, pendingTarget: 'channel_x', targetIsChannel: true }])).toEqual([
      'start',
    ]);
  });

  it('a second tap is a new decision, but only while the listing has not been asked for', () => {
    const gate = createCommunityListingGate();
    expect(gate.evaluate(coldTap)).toBe('hold-announce');
    expect(gate.evaluate({ ...coldTap, landing: 2, pendingTarget: 'g2' })).toBe('hold-announce');
    expect(
      gate.evaluate({ ...coldTap, landing: 2, pendingTarget: 'g2', targetDisplayed: true })
    ).toBe('start');
    // A third tap after the listing was asked for never lists again nor holds anything.
    expect(gate.evaluate({ ...coldTap, landing: 3, pendingTarget: 'g3' })).toBe('idle');
  });

  it('says the hold once per landing, not once per reactive pass', () => {
    expect(run([coldTap, coldTap, coldTap])).toEqual(['hold-announce', 'hold', 'hold']);
  });

  it('once released it does not re-engage after a restore rebuild un-displays the target', () => {
    const gate = createCommunityListingGate();
    expect(gate.evaluate({ ...coldTap, targetDisplayed: true })).toBe('start');
    expect(gate.evaluate({ ...coldTap, targetDisplayed: false })).toBe('idle');
  });
});

describe('sign-out clears the landing (source guard: the shell is not mounted by a unit test)', () => {
  it('handleSignedOut empties notifNav so the next login inherits no pending target', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(
      join(process.cwd(), 'src/lib/components/layout/ChatBackgroundService.svelte'),
      'utf8'
    );
    const handler = source.slice(source.indexOf('function handleSignedOut()'));
    expect(handler.slice(0, handler.indexOf('_loginInProgress = false;'))).toContain(
      'notifNav.clear();'
    );
  });
});
