import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GuideEngine, planGuide, type GuideEnvironment } from '../guideEngine.svelte';
import type { GuideLayout } from '../guideTypes';
import type { HelpId } from '../helpIds';
import { GUIDES } from './index';
import { welcomeTour } from './welcomeTour';
import { whatsNew1100 } from './whatsNew1100';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));

const mode = vi.hoisted(() => ({ value: 'off' as 'on' | 'off' }));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({ mailTabMode: () => mode.value }));

const PHONE: GuideLayout = { phone: true, swipe: true, nativeTabBar: false };

function harness(seen: HelpId[] = ['welcome-tour']) {
  const seenSet = new Set<HelpId>(seen);
  const env: GuideEnvironment = {
    layout: () => PHONE,
    isAnchorRendered: () => true,
    isSeen: (id) => seenSet.has(id),
    seenReady: () => true,
    markSeen: (id) => seenSet.add(id),
    situation: () => 's',
  };
  return { engine: new GuideEngine([whatsNew1100], env), seen: seenSet };
}

beforeEach(() => {
  mode.value = 'off';
});

describe('the 1.10.0 news', () => {
  it('is declared in GUIDES as the one and only news', () => {
    expect(GUIDES.filter((g) => g.news).map((g) => g.id)).toEqual(['whats-new-1-10-0']);
  });

  it('is three one-line items, no paragraph', () => {
    const [step] = whatsNew1100.steps;
    expect(step.items).toHaveLength(3);
    expect(step.body).toBeUndefined();
  });

  it('is one centred step, offered on /posts and recorded once seen', () => {
    expect(whatsNew1100.steps.map((s) => s.anchor)).toEqual([null]);
    const v = harness();
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-10-0');
    v.engine.end('finished');
    expect(v.seen.has('whats-new-1-10-0' as HelpId)).toBe(true);
  });

  it('is not offered off /posts', () => {
    const v = harness();
    v.engine.consider(true, '/chat');
    expect(v.engine.activeId).not.toBe('whats-new-1-10-0');
  });

  it('is recorded as seen when a new account meets the welcome tour first', () => {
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
    expect(seen.has('whats-new-1-10-0' as HelpId)).toBe(true);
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
});
