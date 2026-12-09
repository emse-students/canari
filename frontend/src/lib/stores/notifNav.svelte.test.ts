import { notifNav } from './notifNav.svelte';

/**
 * `enRoute` is what the feed's first-draw hold waits on, so every way a landing stops being on its
 * way must turn it false - or the feed shows skeletons for ever. The target itself stays PENDING
 * after arrival (it is held until displayed, and on a wide screen nothing releases it when the reader
 * leaves `/chat`), which is exactly why `pending` alone cannot be the release.
 */
describe('notifNav.enRoute', () => {
  beforeEach(() => notifNav.clear());

  it('is false with no landing', () => {
    expect(notifNav.enRoute).toBe(false);
  });

  it('is true once a target is published and its route not reached', () => {
    notifNav.navigate('g1', 'tap');
    expect(notifNav.enRoute).toBe(true);
  });

  it('turns false on arrival although the target stays pending (wide screen, success)', () => {
    notifNav.navigate('g1', 'tap');
    notifNav.markArrived();
    expect(notifNav.pending).toBe('g1');
    expect(notifNav.enRoute).toBe(false);
  });

  it('turns false when the landing is abandoned before arriving', () => {
    notifNav.navigate('g1', 'tap');
    notifNav.clear();
    expect(notifNav.enRoute).toBe(false);
  });

  it('is true again for a NEW tap after an earlier landing arrived, same target included', () => {
    notifNav.navigate('g1', 'tap');
    notifNav.markArrived();
    notifNav.navigate('g1', 'tap');
    expect(notifNav.enRoute).toBe(true);
  });
});

/** The route request's end is what lets the community listing release after a leave mid-`goto`. */
describe('notifNav.markRoutingSettled', () => {
  beforeEach(() => notifNav.clear());

  it('settles the current landing', () => {
    notifNav.navigate('g1', 'tap');
    expect(notifNav.routingSettled).toBe(false);
    notifNav.markRoutingSettled(notifNav.landing);
    expect(notifNav.routingSettled).toBe(true);
  });

  it('ignores a stale seq: an older landing ending its goto settles nothing', () => {
    notifNav.navigate('g1', 'tap');
    const stale = notifNav.landing;
    notifNav.navigate('g2', 'tap');
    notifNav.markRoutingSettled(stale);
    expect(notifNav.routingSettled).toBe(false);
  });

  it('turns false again on a new navigate, same target included', () => {
    notifNav.navigate('g1', 'tap');
    notifNav.markRoutingSettled(notifNav.landing);
    notifNav.navigate('g1', 'tap');
    expect(notifNav.routingSettled).toBe(false);
  });
});

/** `routing` is true only while THE LANDING'S OWN route request is in flight, never for the reader's. */
describe('notifNav.routing', () => {
  beforeEach(() => notifNav.clear());

  it('is false until the landing starts its own route request', () => {
    notifNav.navigate('g1', 'tap');
    expect(notifNav.routing).toBe(false);
    notifNav.markRoutingStarted(notifNav.landing);
    expect(notifNav.routing).toBe(true);
  });

  it('ends with the route request', () => {
    notifNav.navigate('g1', 'tap');
    notifNav.markRoutingStarted(notifNav.landing);
    notifNav.markRoutingSettled(notifNav.landing);
    expect(notifNav.routing).toBe(false);
  });

  it('ignores a stale seq and does not carry over to a newer landing', () => {
    notifNav.navigate('g1', 'tap');
    const stale = notifNav.landing;
    notifNav.navigate('g2', 'tap');
    notifNav.markRoutingStarted(stale);
    expect(notifNav.routing).toBe(false);
    notifNav.markRoutingStarted(notifNav.landing);
    notifNav.navigate('g3', 'tap');
    expect(notifNav.routing).toBe(false);
  });
});
