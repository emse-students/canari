// @vitest-environment happy-dom
import { APP_PLACES, mobileNavPlaces } from '$lib/navigation/places';
import {
  GESTURE_LOCK_PX,
  bindSwipeNavTouchListeners,
  DND_DRAGGED_ELEMENT_ID,
  standDownForDndDrag,
  swipePlaces,
  swipeDestinationDrawsBar,
  classifySwipeRelease,
  isSwipeNavArmed,
  isSwipeNavRoute,
  resolveSwipeNavIndex,
  shouldIgnoreSwipeTarget,
  swipeCommitTravelPx,
  swipeNavSlideOriginPx,
  swipeNavTargetHref,
  updateSwipeNavGesture,
  transformTranslateXPx,
} from './swipeNavigation';

/** The Mail gate shut and open, the one gate the bar has. */
const SHUT = { mail: false } as const;
const OPEN = { mail: true } as const;

describe('isSwipeNavRoute', () => {
  it('allows main mobile tab routes', () => {
    expect(isSwipeNavRoute('/posts', SHUT)).toBe(true);
    expect(isSwipeNavRoute('/chat', SHUT)).toBe(true);
    expect(isSwipeNavRoute('/camera', SHUT)).toBe(true);
  });

  it('does not claim a post page: a detail reached by going deeper, whose origin a swipe would lose', () => {
    expect(isSwipeNavRoute('/posts/abc', SHUT)).toBe(false);
    expect(isSwipeNavArmed('/posts/abc', true, SHUT)).toBe(false);
  });

  it('blocks association and profile sub-routes', () => {
    expect(isSwipeNavRoute('/associations/foo/edit', SHUT)).toBe(false);
    expect(isSwipeNavRoute('/profile', SHUT)).toBe(false);
    expect(isSwipeNavRoute('/forms/create', SHUT)).toBe(false);
  });
});

describe('isSwipeNavArmed', () => {
  // WHAT THIS PREDICATE DECIDES IS WHETHER A NON-PASSIVE `touchmove` LISTENER EXISTS, which costs
  // its scroller the compositor for as long as it is bound - so a `true` it does not owe is a
  // scroll defect on every screen it reaches, not a spare gesture. Pinned in both directions.
  it('arms only where the route can swipe AND the viewport has a finger', () => {
    expect(isSwipeNavArmed('/posts', true, SHUT)).toBe(true);
    expect(isSwipeNavArmed('/posts', false, SHUT)).toBe(false);
  });

  it('stays disarmed on every swipe-excluded prefix, finger or not', () => {
    // The five reported ones. `/associations` is where the horizontal tab strip lives, and the
    // `touch-action` that rode along with this listener is what stopped it panning.
    for (const pathname of ['/associations', '/associations/bde', '/profile', '/forms', '/admin']) {
      expect(isSwipeNavArmed(pathname, true, SHUT)).toBe(false);
    }
  });

  it('asks nothing about the moment - only about the screen', () => {
    // The fine half (keyboard, open conversation, overlay depth) belongs to `isSwipeNavActive` and
    // is read at gesture time. If it ever leaks in here, the listener set starts following state
    // that changes under the finger, and a gesture loses its `touchend` mid-drag.
    expect(isSwipeNavArmed('/chat', true, SHUT)).toBe(true);
  });
});

describe('swipeNavTargetHref', () => {
  it('returns adjacent tab href', () => {
    expect(swipeNavTargetHref('/posts', 'next', SHUT)).toBe('/communities');
    expect(swipeNavTargetHref('/communities', 'prev', SHUT)).toBe('/posts');
  });

  it('returns null at ends', () => {
    expect(swipeNavTargetHref('/camera', 'prev', SHUT)).toBeNull();
    expect(swipeNavTargetHref('/dashboard', 'next', SHUT)).toBeNull();
  });

  // C5 (user, 2026-09-29): the camera is a tab LEFT of the feed, so the swipe right from the feed is
  // its `prev` - the right-hand rubber band on `/posts` became a commit - and a swipe left from the
  // camera comes back to the feed.
  it('puts the camera left of the feed, and the feed right of the camera', () => {
    expect(swipeNavTargetHref('/posts', 'prev', SHUT)).toBe('/camera');
    expect(swipeNavTargetHref('/camera', 'next', SHUT)).toBe('/posts');
  });

  it('reaches dashboard directly after chat (notifications moved to header)', () => {
    expect(swipeNavTargetHref('/chat', 'next', SHUT)).toBe('/dashboard');
    expect(swipeNavTargetHref('/dashboard', 'prev', SHUT)).toBe('/chat');
  });
});

describe('the swipe walks the bar (owner, 2026-12-10: it skipped the mail page)', () => {
  it('goes chat -> mail -> dashboard and back while the Mail gate is open', () => {
    expect(swipeNavTargetHref('/chat', 'next', OPEN)).toBe('/mail');
    expect(swipeNavTargetHref('/mail', 'next', OPEN)).toBe('/dashboard');
    expect(swipeNavTargetHref('/dashboard', 'prev', OPEN)).toBe('/mail');
    expect(swipeNavTargetHref('/mail', 'prev', OPEN)).toBe('/chat');
  });

  it('skips mail as the bar does while the gate is shut, and /mail is no swipe route', () => {
    expect(swipeNavTargetHref('/chat', 'next', SHUT)).toBe('/dashboard');
    expect(isSwipeNavRoute('/mail', SHUT)).toBe(false);
    expect(isSwipeNavRoute('/mail', OPEN)).toBe(true);
    expect(isSwipeNavArmed('/mail', true, OPEN)).toBe(true);
  });

  it('is the camera then exactly the bar, for both gate states', () => {
    for (const gates of [SHUT, OPEN]) {
      expect(swipePlaces(gates).map((p) => p.id)).toEqual([
        'camera',
        ...mobileNavPlaces(gates).map((p) => p.id),
      ]);
    }
  });
});

describe('shouldIgnoreSwipeTarget', () => {
  it('ignores data-swipe-nav-ignore', () => {
    document.body.innerHTML = '<div data-swipe-nav-ignore><button id="t">Tab</button></div>';
    expect(shouldIgnoreSwipeTarget(document.getElementById('t'))).toBe(true);
  });

  it('ignores data-swipe-reply message bubbles', () => {
    document.body.innerHTML = '<div data-swipe-reply><span id="m">Hi</span></div>';
    expect(shouldIgnoreSwipeTarget(document.getElementById('m'))).toBe(true);
  });

  it('ignores a touch that STARTS inside data-owns-horizontal-swipe, decided from the target alone', () => {
    // A mail row's swipe and the tab swipe both heard the same stroke (iPhone, 2026-12-10).
    document.body.innerHTML =
      '<ul data-owns-horizontal-swipe><li><button id="row" type="button">Mail</button></li></ul>' +
      '<ul><li><button id="plain" type="button">Card</button></li></ul>';
    expect(shouldIgnoreSwipeTarget(document.getElementById('row'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(document.getElementById('plain'))).toBe(false);
  });

  it('does NOT ignore a plain link or button - a feed of card links must stay swipeable', () => {
    // Used to be excluded outright, which left almost nothing in a card-heavy feed able to start
    // the gesture. `classifySwipeRelease` is what actually tells a tap from a drag, by
    // displacement - not this predicate, and not the element's tag.
    document.body.innerHTML =
      '<a id="link" href="/calendar">Agenda</a><button id="btn" type="button">Go</button>';
    expect(shouldIgnoreSwipeTarget(document.getElementById('link'))).toBe(false);
    expect(shouldIgnoreSwipeTarget(document.getElementById('btn'))).toBe(false);
  });

  it('ignores a link or button inside a data-swipe-nav-ignore region (the app headers)', () => {
    document.body.innerHTML =
      '<header data-swipe-nav-ignore><a id="brand" href="/posts">Canari</a>' +
      '<button id="avatar" type="button">Profile</button></header>';
    expect(shouldIgnoreSwipeTarget(document.getElementById('brand'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(document.getElementById('avatar'))).toBe(true);
  });
});

describe('gesture classification', () => {
  // jsdom reports 1024, so a quarter of the screen is 256px here.
  const SLOW_MS = 600;

  it('locks horizontal after dominant move', () => {
    const state = updateSwipeNavGesture(
      { startX: 0, startY: 0, startedAt: 0, phase: 'pending', dragPx: 0 },
      40,
      2
    );
    expect(state.phase).toBe('horizontal');
    expect(classifySwipeRelease(-300, 2, state.phase, SLOW_MS)).toBe('next');
  });

  // THE MI 9T READING (2026-10-21): Chrome's first delivered move is past its 8 dp slop, at 9-11 px
  // on a slow thumb. Left `pending` there, the move went unclaimed and Chrome took the touch.
  it('locks on the first move Chrome delivers past its 8 dp slop', () => {
    expect(GESTURE_LOCK_PX).toBeLessThanOrEqual(8);
    const fresh = { startX: 0, startY: 0, startedAt: 0, phase: 'pending' as const, dragPx: 0 };
    expect(updateSwipeNavGesture(fresh, 9, 0).phase).toBe('horizontal');
    expect(updateSwipeNavGesture(fresh, -10, 1).phase).toBe('horizontal');
    expect(updateSwipeNavGesture(fresh, 1, 9).phase).toBe('vertical');
  });

  it('stays pending under the lock, so a still finger claims nothing', () => {
    const fresh = { startX: 0, startY: 0, startedAt: 0, phase: 'pending' as const, dragPx: 0 };
    expect(updateSwipeNavGesture(fresh, GESTURE_LOCK_PX - 1, 0).phase).toBe('pending');
  });

  it('treats vertical scroll as non-navigating', () => {
    const state = updateSwipeNavGesture(
      { startX: 0, startY: 0, startedAt: 0, phase: 'pending', dragPx: 0 },
      4,
      50
    );
    expect(state.phase).toBe('vertical');
    expect(classifySwipeRelease(100, 50, state.phase, SLOW_MS)).toBeNull();
  });

  // THE REPORT THIS SECTION EXISTS FOR (user, 2026-09-29): a tap that drifts changed the page.
  it('refuses a slow drift that clears the floor but not a quarter of the screen', () => {
    expect(swipeCommitTravelPx()).toBe(256);
    expect(classifySwipeRelease(-90, 8, 'horizontal', 260)).toBeNull();
  });

  it('commits a flick that never reaches the travel distance', () => {
    expect(classifySwipeRelease(-90, 8, 'horizontal', 120)).toBe('next');
  });

  it('refuses a flick below the floor, however brief', () => {
    expect(classifySwipeRelease(-30, 2, 'horizontal', 20)).toBeNull();
  });

  it('commits a deliberate drag at any speed once it passes a quarter of the screen', () => {
    expect(classifySwipeRelease(300, 20, 'horizontal', 1500)).toBe('prev');
  });
});

describe('swipeNavSlideOriginPx', () => {
  it('hands the release a magnitude, so the keyframes carry the direction', () => {
    expect(swipeNavSlideOriginPx(-140)).toBe(140);
    expect(swipeNavSlideOriginPx(140)).toBe(140);
  });

  it('never places a page beyond the screen it slides in from', () => {
    expect(swipeNavSlideOriginPx(-9000)).toBe(1024);
  });
});

describe('resolveSwipeNavIndex', () => {
  it('maps nested post route to posts index, which the camera precedes', () => {
    expect(resolveSwipeNavIndex('/camera', SHUT)).toBe(0);
    expect(resolveSwipeNavIndex('/posts/x', SHUT)).toBe(1);
  });
});

describe('transformTranslateXPx', () => {
  // The released page keeps moving; the view transition must start where it has GOT to, read off
  // the computed transform mid-transition (user, 2026-09-30: the stop in the middle of a fast swipe).
  it('reads the horizontal translation of a 2D and a 3D matrix, as a magnitude', () => {
    expect(transformTranslateXPx('matrix(1, 0, 0, 1, -142.5, 0)')).toBe(142.5);
    expect(transformTranslateXPx('matrix(1, 0, 0, 1, 90, 0)')).toBe(90);
    expect(
      transformTranslateXPx('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -210, 0, 0, 1)')
    ).toBe(210);
  });

  it('reads no movement for no transform, or one it cannot parse', () => {
    expect(transformTranslateXPx('none')).toBe(0);
    expect(transformTranslateXPx('')).toBe(0);
    expect(transformTranslateXPx('translateX(20px)')).toBe(0);
  });
});

describe('swipeDestinationDrawsBar', () => {
  // The bar's old view-transition capture stays painted only toward a page that draws a bar: toward
  // the camera it would float over the sliding pages.
  it('is false toward the camera and true toward every bar tab, mail included', () => {
    expect(swipeDestinationDrawsBar(swipeNavTargetHref('/posts', 'prev', SHUT)!)).toBe(false);
    for (const gates of [SHUT, OPEN]) {
      for (const p of mobileNavPlaces(gates)) {
        expect(swipeDestinationDrawsBar(p.href), p.id).toBe(true);
      }
    }
    expect(swipeDestinationDrawsBar(swipeNavTargetHref('/camera', 'next', SHUT)!)).toBe(true);
  });
});

describe('swipePlaces', () => {
  // The camera is a SWIPE place and nothing else: a `mobileNav` camera would have drawn a fifth icon
  // in BottomNav, in the native iOS bar and - through APP_PLACES - in the desktop sidebar.
  it('has the camera in no bar', () => {
    expect(APP_PLACES.some((p) => p.id === 'camera' || p.href === '/camera')).toBe(false);
    expect(swipePlaces(SHUT)[0].id).toBe('camera');
  });
});

describe('bindSwipeNavTouchListeners', () => {
  it('hears a touchstart whose target stops propagation (a svelte-dnd-action row)', () => {
    const shell = document.createElement('div');
    const row = document.createElement('button');
    shell.appendChild(row);
    document.body.appendChild(shell);
    row.addEventListener('touchstart', (e) => e.stopPropagation());
    const onStart = vi.fn();
    const onMove = vi.fn();
    const unbind = bindSwipeNavTouchListeners(shell, onStart, onMove);

    row.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
    row.dispatchEvent(new Event('touchmove', { bubbles: true, cancelable: true }));
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledTimes(1);

    unbind();
    row.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }));
    expect(onStart).toHaveBeenCalledTimes(1);
    shell.remove();
  });
});

describe('standDownForDndDrag - a swipe never outlives a reorder', () => {
  const horizontal = {
    startX: 10,
    startY: 10,
    startedAt: 0,
    phase: 'horizontal' as const,
    dragPx: 120,
  };

  it('a drag in flight (the dnd library dragged clone) ends the swipe: it cannot navigate', () => {
    const clone = document.createElement('div');
    clone.id = DND_DRAGGED_ELEMENT_ID;
    document.body.appendChild(clone);
    try {
      const next = standDownForDndDrag(horizontal);
      expect(next.phase).toBe('ignored');
    } finally {
      clone.remove();
    }
  });

  it('with no drag started, the same gesture is untouched and a plain swipe navigates', () => {
    expect(standDownForDndDrag(horizontal)).toBe(horizontal);
    expect(classifySwipeRelease(180, 4, 'horizontal', 120)).toBe('prev');
  });
});
