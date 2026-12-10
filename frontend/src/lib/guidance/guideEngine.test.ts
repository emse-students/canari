/**
 * THE ENGINE'S DECISIONS, WITHOUT A DOM, A SERVER OR A CLOCK: which help starts, which steps a
 * layout shows, what a missing target does, how it ends, and that every end is recorded once.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GuideEngine, planGuide, type GuideEnvironment } from './guideEngine.svelte';
import type { GuideDefinition, GuideLayout, GuideStep } from './guideTypes';
import type { HelpId } from './helpIds';
import { welcomeTour } from './guides/welcomeTour';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));

const PHONE: GuideLayout = { phone: true, swipe: true, nativeTabBar: false };
const DESKTOP: GuideLayout = { phone: false, swipe: false, nativeTabBar: false };

const text = () => 'x';
const step = (id: string, anchor: string | null, extra: Partial<GuideStep> = {}): GuideStep => ({
  id,
  anchor,
  title: text,
  body: text,
  ...extra,
});

/** A tour under the one listed id, so `markSeen` receives a real `HelpId`. */
function tour(steps: GuideStep[], kind: 'tour' | 'hint' = 'tour'): GuideDefinition {
  return { id: 'welcome-tour', kind, appliesTo: (p) => p === '/posts', steps };
}

function harness(guides: GuideDefinition[], options: { layout?: GuideLayout } = {}) {
  const rendered = new Set<string>();
  const seen = new Set<HelpId>();
  let ready = true;
  let situation = 'a';
  const markSeen = vi.fn((id: HelpId) => seen.add(id));
  let layout = options.layout ?? PHONE;
  const env: GuideEnvironment = {
    layout: () => layout,
    isAnchorRendered: (a) => rendered.has(a),
    isSeen: (id) => seen.has(id),
    seenReady: () => ready,
    markSeen,
    situation: () => situation,
  };
  const engine = new GuideEngine(guides, env);
  return {
    engine,
    rendered,
    seen,
    markSeen,
    setReady: (v: boolean) => (ready = v),
    setSituation: (v: string) => (situation = v),
    setLayout: (v: GuideLayout) => (layout = v),
    stepId: () => engine.view?.step.id ?? null,
  };
}

describe('planGuide', () => {
  it('keeps the declared order and leaves out what the layout does not have', () => {
    const rendered = new Set(['nav.posts', 'nav.chat', 'nav.dashboard', 'nav.profile']);
    const { steps, skipped } = planGuide(welcomeTour, PHONE, (a) => rendered.has(a));
    expect(steps.map((s) => s.id)).toEqual([
      'welcome',
      'feed',
      'chats',
      'camera',
      'agenda',
      'profile',
    ]);
    // The mail step waits on the server mode, which is off here.
    expect(skipped).toEqual([{ step: 'mail', reason: 'layout' }]);
  });

  it('drops the camera on a layout without the swipe, and points the agenda at the rail', () => {
    const rendered = new Set(['nav.posts', 'nav.chat', 'nav.calendar', 'nav.profile']);
    const { steps, skipped } = planGuide(welcomeTour, DESKTOP, (a) => rendered.has(a));
    expect(steps.map((s) => s.id)).toEqual(['welcome', 'feed', 'chats', 'agenda', 'profile']);
    expect(skipped).toEqual([
      { step: 'mail', reason: 'layout' },
      { step: 'camera', reason: 'layout' },
    ]);
  });

  it('skips at once a step whose anchor the settled layout did not render', () => {
    const rendered = new Set(['nav.posts', 'nav.profile']);
    const { steps, skipped } = planGuide(welcomeTour, DESKTOP, (a) => rendered.has(a));
    expect(steps.map((s) => s.id)).toEqual(['welcome', 'feed', 'profile']);
    expect(skipped).toEqual([
      { step: 'chats', reason: 'not-rendered' },
      { step: 'mail', reason: 'layout' },
      { step: 'camera', reason: 'layout' },
      { step: 'agenda', reason: 'not-rendered' },
    ]);
  });
});

describe('GuideEngine', () => {
  let h: ReturnType<typeof harness>;

  beforeEach(() => {
    h = harness([tour([step('one', null), step('two', 'a'), step('three', 'b')])]);
    h.rendered.add('a').add('b');
  });

  it('starts only when quiet, on a route it applies to, once the seen set is known', () => {
    h.engine.consider(false, '/posts');
    expect(h.engine.view).toBeNull();
    h.engine.consider(true, '/chat');
    expect(h.engine.view).toBeNull();
    h.setReady(false);
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();
    h.setReady(true);
    h.engine.consider(true, '/posts');
    expect(h.stepId()).toBe('one');
    expect(h.engine.view?.position).toBe(1);
    expect(h.engine.view?.total).toBe(3);
    expect(h.engine.view?.modal).toBe(true);
  });

  it('walks the steps in order, back and forth, and records the finish once', () => {
    h.engine.consider(true, '/posts');
    h.engine.next();
    expect(h.stepId()).toBe('two');
    h.engine.previous();
    expect(h.stepId()).toBe('one');
    h.engine.previous();
    expect(h.stepId()).toBe('one');
    h.engine.next();
    h.engine.next();
    expect(h.stepId()).toBe('three');
    expect(h.engine.view?.position).toBe(3);
    h.engine.next();
    expect(h.engine.view).toBeNull();
    expect(h.markSeen).toHaveBeenCalledTimes(1);
    expect(h.markSeen).toHaveBeenCalledWith('welcome-tour');
  });

  it('shows the welcome tour once to EVERY account that has not seen it - new or existing alike', () => {
    // Owner, 2026-11-02: no new-account condition. The engine reads nothing about an account but its
    // seen set, so an account years old that never saw the tour gets it exactly like one made today.
    h.engine.consider(true, '/posts');
    expect(h.stepId()).toBe('one');
    h.engine.end('skipped');
    expect(h.markSeen).toHaveBeenCalledExactlyOnceWith('welcome-tour');
    // Once seen, never again on its own - only a replay from Settings brings it back.
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();

    // Another account on the same install, existing, that never saw it: shown to it too, once.
    h.engine.reset();
    h.seen.clear();
    h.engine.consider(true, '/posts');
    expect(h.stepId()).toBe('one');
  });

  it('does not start a seen help again', () => {
    h.seen.add('welcome-tour');
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();
  });

  it.each(['skipped', 'escape', 'back', 'navigation'] as const)(
    'records the help as seen when it ends by %s',
    (reason) => {
      h.engine.consider(true, '/posts');
      h.engine.end(reason);
      expect(h.engine.view).toBeNull();
      expect(h.markSeen).toHaveBeenCalledWith('welcome-tour');
      // Ending twice records nothing more.
      h.engine.end(reason);
      expect(h.markSeen).toHaveBeenCalledTimes(1);
    }
  );

  it('replays a seen help when asked, and only on a route it applies to', () => {
    h.seen.add('welcome-tour');
    h.engine.request('welcome-tour');
    h.engine.consider(true, '/settings/preferences');
    expect(h.engine.view).toBeNull();
    expect(h.engine.requestedId).toBe('welcome-tour');
    h.engine.consider(true, '/posts');
    expect(h.stepId()).toBe('one');
    expect(h.engine.requestedId).toBeNull();
  });

  it('skips a step whose target left after the plan (a breakpoint crossed), never waiting', () => {
    h.engine.consider(true, '/posts');
    h.rendered.delete('a');
    h.engine.next();
    expect(h.stepId()).toBe('three');
    expect(h.engine.view?.total).toBe(2);
    expect(h.engine.view?.position).toBe(2);
  });

  it('re-plans when the layout crosses a breakpoint, so a `when` is read again', () => {
    const g = harness(
      [
        tour([
          step('one', null),
          step('swipe-only', null, { when: (l) => l.swipe }),
          step('three', null),
        ]),
      ],
      { layout: DESKTOP }
    );
    g.engine.consider(true, '/posts');
    expect(g.engine.view?.total).toBe(2);
    // Narrowed to a phone: the swipe step exists now, and the reader stays where they were.
    g.setLayout(PHONE);
    g.engine.layoutChanged();
    expect(g.stepId()).toBe('one');
    expect(g.engine.view?.total).toBe(3);
    g.engine.next();
    expect(g.stepId()).toBe('swipe-only');
    // Widened again ON that step: it leaves the plan, and the next declared step takes its place.
    g.setLayout(DESKTOP);
    g.engine.layoutChanged();
    expect(g.stepId()).toBe('three');
    expect(g.engine.view?.position).toBe(2);
    expect(g.engine.view?.total).toBe(2);
    // Back on a phone on the last step: the swipe step returns BEHIND the reader, who stays put.
    g.setLayout(PHONE);
    g.engine.layoutChanged();
    expect(g.stepId()).toBe('three');
    expect(g.engine.view?.position).toBe(3);
    g.engine.next();
    expect(g.engine.view).toBeNull();
    expect(g.markSeen).toHaveBeenCalledTimes(1);
  });

  it('finishes the help when a layout change leaves no step at or after the current one', () => {
    const g = harness([
      tour([step('one', null), step('swipe-only', null, { when: (l) => l.swipe })]),
    ]);
    g.engine.consider(true, '/posts');
    g.engine.next();
    expect(g.stepId()).toBe('swipe-only');
    g.setLayout(DESKTOP);
    g.engine.layoutChanged();
    expect(g.engine.view).toBeNull();
    expect(g.markSeen).toHaveBeenCalledWith('welcome-tour');
  });

  it('forgets the leaving account on reset: its suspended run never resumes for the next', () => {
    // Account A: the tour runs, then is suspended (a call, a modal) - still active, not ended.
    h.engine.consider(true, '/posts');
    h.engine.next();
    expect(h.stepId()).toBe('two');
    h.engine.consider(false, '/posts');
    expect(h.engine.activeId).toBe('welcome-tour');
    // A signs out; B signs in, and B has seen the tour on another device.
    h.engine.reset();
    h.seen.add('welcome-tour');
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();
    expect(h.engine.activeId).toBeNull();
    expect(h.markSeen).not.toHaveBeenCalled();
  });

  it('a pending replay does not survive the account that asked for it', () => {
    h.seen.add('welcome-tour');
    h.engine.request('welcome-tour');
    h.engine.reset();
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();
    expect(h.engine.requestedId).toBeNull();
  });

  it('moves on when the layout changes under the step on screen', () => {
    h.engine.consider(true, '/posts');
    h.engine.next();
    expect(h.stepId()).toBe('two');
    h.rendered.delete('a');
    h.engine.layoutChanged();
    expect(h.stepId()).toBe('three');
  });

  it('puts back unseen a help with nothing to show, and does not retry it in the same situation', () => {
    const g = harness([tour([step('only', 'missing')], 'hint')]);
    g.engine.consider(true, '/posts');
    expect(g.engine.view).toBeNull();
    expect(g.engine.activeId).toBeNull();
    expect(g.markSeen).not.toHaveBeenCalled();
    // The same situation: nothing changes, nothing is retried.
    g.rendered.add('missing');
    g.engine.consider(true, '/posts');
    expect(g.engine.view).toBeNull();
    // A new situation (an anchor mounted): offered again, and shown.
    g.setSituation('b');
    g.engine.consider(true, '/posts');
    expect(g.stepId()).toBe('only');
    expect(g.engine.view?.modal).toBe(false);
  });

  it('refuses to replay an id no guide declares', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g = harness([]);
    g.engine.request('welcome-tour');
    expect(g.engine.requestedId).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });
});

describe('at most one help per visit (2026-11-03)', () => {
  const hint = (id: HelpId, anchor: string): GuideDefinition => ({
    id,
    kind: 'hint',
    appliesTo: (p) => p === '/posts',
    steps: [step('only', anchor)],
  });
  const two = () => harness([tour([step('one', null)]), hint('hint-create-post', 'compose')]);

  it('offers no second help once one was shown, and offers it on the next visit', () => {
    const v1 = two();
    v1.rendered.add('compose');
    v1.engine.consider(true, '/posts');
    expect(v1.engine.activeId).toBe('welcome-tour');
    v1.engine.end('finished');
    v1.engine.consider(true, '/posts');
    expect(v1.engine.view).toBeNull();
    expect(v1.seen.has('hint-create-post')).toBe(false);
    // The next app open is a new engine over the same account: the tour is seen, the hint is offered.
    const v2 = two();
    v2.rendered.add('compose');
    v2.seen.add('welcome-tour');
    v2.engine.consider(true, '/posts');
    expect(v2.engine.activeId).toBe('hint-create-post');
  });

  it('lets another help run after one declined as not-rendered', () => {
    const g = harness([hint('hint-create-event', 'missing'), hint('hint-create-post', 'compose')]);
    g.rendered.add('compose');
    g.engine.consider(true, '/posts'); // the first declines: nothing drawn, the next starts in the same pass
    expect(g.engine.activeId).toBe('hint-create-post');
  });

  it('counts a replay as the help of the visit, and never blocks one', () => {
    const g = two();
    g.rendered.add('compose');
    g.seen.add('welcome-tour');
    g.engine.request('welcome-tour');
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBe('welcome-tour');
    g.engine.end('finished');
    g.engine.consider(true, '/posts');
    expect(g.engine.view).toBeNull();
    g.engine.request('welcome-tour');
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBe('welcome-tour');
  });
});

describe('a help only for some accounts (`eligible`)', () => {
  const only = (eligible: () => boolean): GuideDefinition => ({
    id: 'hint-asso-post-as',
    kind: 'hint',
    appliesTo: (p) => p === '/posts',
    eligible,
    steps: [step('only', 'compose')],
  });

  it('never offers the help to an account it is not for, and offers it once the answer is yes', () => {
    let yes = false;
    const g = harness([only(() => yes)]);
    g.rendered.add('compose');
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBeNull();
    expect(g.markSeen).not.toHaveBeenCalled();
    yes = true; // the probe answered: the scheduler asks again
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBe('hint-asso-post-as');
  });

  it('holds a replay back for an account it is not for', () => {
    const g = harness([only(() => false)]);
    g.rendered.add('compose');
    g.engine.request('hint-asso-post-as');
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBeNull();
  });

  it('lets another help run when the first is not for this account', () => {
    const other: GuideDefinition = {
      id: 'hint-create-post',
      kind: 'hint',
      appliesTo: (p) => p === '/posts',
      steps: [step('only', 'compose')],
    };
    const g = harness([only(() => false), other]);
    g.rendered.add('compose');
    g.engine.consider(true, '/posts');
    expect(g.engine.activeId).toBe('hint-create-post');
  });
});

describe('a help with nothing to draw does not hide the next candidate (alpha.3 reading)', () => {
  it('an empty-shop hint is put back and the manager hint starts in the same pass', async () => {
    const { associationShopHint } = await import('./guides/associationShopHint');
    const { associationManageHint } = await import('./guides/associationManageHint');
    // The reading account: a global admin on an association with an empty shop - the Gestion link
    // and the Agenda row are drawn, the Shop row is not.
    const h = harness([associationShopHint, associationManageHint]);
    h.rendered.add('asso.manage');
    h.rendered.add('asso.agenda');
    h.engine.consider(true, '/associations/bde-emse');
    expect(h.engine.activeId).toBe('hint-asso-manage');
    expect(h.stepId()).toBe('manage');
  });
});

describe('a one-step hint is recorded when it is shown (CanaReels, 2026-12-08)', () => {
  it('is seen at the first showing, so a reload that never ends the run cannot bring it back', () => {
    const h = harness([tour([step('only', 'a')], 'hint')]);
    h.rendered.add('a');
    h.engine.consider(true, '/posts');
    expect(h.stepId()).toBe('only');
    // Nothing ended the run (no "Passer", no navigation): the page is simply reloaded here.
    expect(h.markSeen).toHaveBeenCalledTimes(1);
    expect(h.seen.has('welcome-tour')).toBe(true);
    const reopened = harness([tour([step('only', 'a')], 'hint')]);
    reopened.rendered.add('a');
    for (const id of h.seen) reopened.seen.add(id);
    reopened.engine.consider(true, '/posts');
    expect(reopened.engine.view).toBeNull();
  });

  it('does not record a hint with several steps, nor a tour, before its end', () => {
    const multi = harness([tour([step('one', 'a'), step('two', 'a')], 'hint')]);
    multi.rendered.add('a');
    multi.engine.consider(true, '/posts');
    expect(multi.markSeen).not.toHaveBeenCalled();
    const t = harness([tour([step('only', 'a')], 'tour')]);
    t.rendered.add('a');
    t.engine.consider(true, '/posts');
    expect(t.markSeen).not.toHaveBeenCalled();
  });

  it('leaves a one-step hint whose anchor is absent unseen: nothing was shown, nothing is recorded', () => {
    const h = harness([tour([step('only', 'missing')], 'hint')]);
    h.engine.consider(true, '/posts');
    expect(h.engine.view).toBeNull();
    expect(h.markSeen).not.toHaveBeenCalled();
    expect(h.seen.has('welcome-tour')).toBe(false);
  });
});
