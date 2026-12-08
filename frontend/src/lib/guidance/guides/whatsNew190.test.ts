import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GuideEngine, planGuide, type GuideEnvironment } from '../guideEngine.svelte';
import type { GuideLayout } from '../guideTypes';
import type { HelpId } from '../helpIds';
import { GUIDES } from './index';
import { welcomeTour } from './welcomeTour';
import { whatsNew190, whatsNew190Mail } from './whatsNew190';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));

const mode = vi.hoisted(() => ({ value: 'off' as 'on' | 'off' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({ mailTabMode: () => mode.value }));

const PHONE: GuideLayout = { phone: true, swipe: true, nativeTabBar: false };

function harness(rendered: string[], seen: HelpId[] = ['welcome-tour']) {
  const seenSet = new Set<HelpId>(seen);
  const env: GuideEnvironment = {
    layout: () => PHONE,
    isAnchorRendered: (a) => rendered.includes(a),
    isSeen: (id) => seenSet.has(id),
    seenReady: () => true,
    markSeen: (id) => seenSet.add(id),
    situation: () => 's',
  };
  return { engine: new GuideEngine([whatsNew190Mail, whatsNew190], env), seen: seenSet };
}

beforeEach(() => {
  mode.value = 'off';
});

describe('the 1.9.0 news', () => {
  it('is declared in GUIDES, mail first, both as news', () => {
    const ids = GUIDES.filter((g) => g.news).map((g) => g.id);
    expect(ids).toEqual(['whats-new-1-9-0-mail', 'whats-new-1-9-0']);
  });

  it('leaves the mail step out while the server mode is off, and shows the rest', () => {
    const v = harness(['nav.mail', 'posts.reels']);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-9-0');
  });

  it('never burns the mail step: seeing the general news leaves it unseen', () => {
    const v = harness(['nav.mail', 'posts.reels']);
    v.engine.consider(true, '/posts');
    v.engine.end('finished');
    expect(v.seen.has('whats-new-1-9-0')).toBe(true);
    expect(v.seen.has('whats-new-1-9-0-mail')).toBe(false);
  });

  it('offers the mail step first once the mode is on, then the general one on the next visit', () => {
    mode.value = 'on';
    const v = harness(['nav.mail', 'posts.reels']);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-9-0-mail');
    v.engine.end('finished');
    expect(v.seen.has('whats-new-1-9-0-mail')).toBe(true);
  });

  it('does not record the mail step for an account whose tab is not drawn', () => {
    mode.value = 'on';
    const v = harness(['posts.reels']);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-9-0');
    expect(v.seen.has('whats-new-1-9-0-mail')).toBe(false);
  });

  it('points the mail step at the mail tab, and the general news has a centred last step', () => {
    expect(whatsNew190Mail.steps.map((s) => s.anchor)).toEqual(['nav.mail']);
    expect(whatsNew190.steps.map((s) => s.anchor)).toEqual(['posts.reels', null]);
  });
});

describe('a NEW account after the mail flip: the welcome tour points at the Mail tab', () => {
  const tourSteps = (rendered: string[]) =>
    planGuide(welcomeTour, PHONE, (a) => rendered.includes(a)).steps.map((s) => s.id);
  const ALL = ['nav.posts', 'nav.chat', 'nav.dashboard', 'nav.profile', 'nav.mail'];

  it('includes the mail step while the mode is on and the tab is drawn', () => {
    mode.value = 'on';
    expect(tourSteps(ALL)).toContain('mail');
  });

  it('leaves it out while the mode is off, or when the tab is not drawn', () => {
    mode.value = 'off';
    expect(tourSteps(ALL)).not.toContain('mail');
    mode.value = 'on';
    expect(tourSteps(ALL.filter((a) => a !== 'nav.mail'))).not.toContain('mail');
  });

  it('still records both 1.9.0 ids as seen when the tour is first met', () => {
    mode.value = 'on';
    const seen = new Set<HelpId>();
    const env: GuideEnvironment = {
      layout: () => PHONE,
      isAnchorRendered: () => true,
      isSeen: (id) => seen.has(id),
      seenReady: () => true,
      markSeen: (id) => seen.add(id),
      situation: () => 's',
    };
    const engine = new GuideEngine([welcomeTour, ...GUIDES.filter((g) => g.news)], env);
    engine.consider(true, '/posts');
    expect(engine.activeId).toBe('welcome-tour');
    engine.end('finished');
    expect(seen.has('whats-new-1-9-0' as HelpId)).toBe(true);
    expect(seen.has('whats-new-1-9-0-mail' as HelpId)).toBe(true);
  });
});
