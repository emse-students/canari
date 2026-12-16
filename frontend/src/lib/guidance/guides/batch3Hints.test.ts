/**
 * BATCH 3 - associations and the campus space: the association shop hint,
 * the publish-as hint, the manager hints (the page, the management hub) and "Mon espace". Each on
 * its route only, every step kept on both layouts once its anchors are drawn, a step whose control
 * is not drawn for this account left out, and the anchors really named in the sources (a renamed
 * anchor fails here rather than silently skipping the step in production).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { planGuide } from '../guideEngine.svelte';
import type { GuideDefinition, GuideLayout } from '../guideTypes';
import { isHelpId } from '../helpIds';
import { GUIDES } from './index';
import { associationShopHint } from './associationShopHint';
import { associationManageHint, associationManageHubHint } from './associationManageHint';
import { postAsHint } from './postAsHint';
import { namesAnchor, marksPerTabAnchor } from './anchorMarks.test-helper';
import { isAssociationManagementHub, isAssociationPage } from './associationRoutes';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));
vi.mock('$lib/posts/postAsAccess.svelte', () => ({ canPostAsAssociation: () => true }));

const PHONE: GuideLayout = { phone: true, swipe: true, nativeTabBar: false };
const DESKTOP: GuideLayout = { phone: false, swipe: false, nativeTabBar: false };
const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(resolve(here, '../../..', rel), 'utf8');

const PAGE = 'lib/components/associations/AssociationDetailView.svelte';
const HUB = 'routes/associations/[slug]/edit/[[section]]/+page.svelte';
const HUB_VIEW = 'lib/associations/editSectionView.ts';

const CASES: {
  guide: GuideDefinition;
  route: string;
  elsewhere: string;
  files: string[];
  anchors: string[];
}[] = [
  {
    guide: associationShopHint,
    route: '/associations/bde-emse',
    elsewhere: '/associations/bde-emse/edit',
    files: [PAGE],
    anchors: ['asso.shop'],
  },
  {
    guide: postAsHint,
    route: '/posts',
    elsewhere: '/chat',
    files: ['routes/posts/+page.svelte', 'lib/components/navigation/MobileHeader.svelte'],
    anchors: ['posts.compose'],
  },
  {
    guide: associationManageHint,
    route: '/associations/bde-emse',
    elsewhere: '/associations/bde-emse/edit',
    files: [PAGE],
    anchors: ['asso.manage', 'asso.agenda'],
  },
  {
    guide: associationManageHubHint,
    route: '/associations/bde-emse/edit',
    elsewhere: '/associations/bde-emse',
    files: [HUB, HUB_VIEW],
    anchors: ['asso.edit.members', 'asso.edit.audience'],
  },
];

describe.each(CASES)('$guide.id', ({ guide, route, elsewhere, files, anchors }) => {
  it('is a hint under a listed id, registered, applying to its route only', () => {
    expect(isHelpId(guide.id)).toBe(true);
    expect(guide.kind).toBe('hint');
    expect(GUIDES).toContain(guide);
    expect(guide.appliesTo(route)).toBe(true);
    expect(guide.appliesTo(elsewhere)).toBe(false);
  });

  it('keeps every step on both layouts once its anchors are drawn', () => {
    for (const layout of [PHONE, DESKTOP]) {
      const { steps, skipped } = planGuide(guide, layout, (a) => anchors.includes(a));
      expect(steps.map((s) => s.id)).toEqual(guide.steps.map((s) => s.id));
      expect(skipped).toEqual([]);
    }
  });

  it('leaves a step out, not-rendered, where its control is not drawn', () => {
    const { steps, skipped } = planGuide(guide, PHONE, () => false);
    expect(steps).toEqual([]);
    expect(skipped.every((s) => s.reason === 'not-rendered')).toBe(true);
  });

  it('names anchors the sources really mark', () => {
    const source = files.map(src).join('\n');
    for (const anchor of anchors) {
      // The feed tabs mark themselves from one template, `posts.tab.${tab.feed}`.
      const perTab =
        anchor.startsWith('posts.tab.') &&
        marksPerTabAnchor(source) &&
        source.includes(`{ feed: '${anchor.slice('posts.tab.'.length)}'`);
      expect(namesAnchor(source, anchor) || perTab, anchor).toBe(true);
    }
  });
});

describe('eligibility is the page facts the control is drawn by', () => {
  it('an empty shop (no Shop row) and a non-manager are shown nothing', () => {
    expect(planGuide(associationShopHint, PHONE, () => false).steps).toEqual([]);
    const drawn = new Set(['asso.shop']);
    expect(planGuide(associationManageHint, PHONE, (x) => drawn.has(x)).steps).toEqual([]);
  });

  it('a manager without the audience right is shown the members row only', () => {
    const { steps } = planGuide(associationManageHubHint, PHONE, (a) => a === 'asso.edit.members');
    expect(steps.map((s) => s.id)).toEqual(['members']);
  });

  it('the page marks the Shop row, which the hub draws only when the association sells something', () => {
    expect(src(PAGE)).toContain("if (section === 'shop') return 'asso.shop'");
    expect(src('lib/associations/publicSections.ts')).toContain('content.productCount > 0');
  });

  it('no hint text says one joins an association (one pays a cotisation in the shop)', () => {
    const fr = JSON.parse(src('../messages/fr.json')) as Record<string, string>;
    const en = JSON.parse(src('../messages/en.json')) as Record<string, string>;
    for (const [key, text] of [...Object.entries(fr), ...Object.entries(en)]) {
      if (key.startsWith('guide_hint_asso_')) expect(text, key).not.toMatch(/rejoindre|\bjoin/i);
    }
  });

  it('the agenda row is marked only for a manager who may propose events', () => {
    expect(src(PAGE)).toContain("canManage && canProposeEvent ? 'asso.agenda'");
  });

  it('the publish-as hint reads the picker list and declares no replay', () => {
    expect(postAsHint.eligible).toBeTypeOf('function');
    expect(postAsHint.replay).toBeUndefined();
    expect(src('lib/posts/postAsAccess.svelte.ts')).toContain('listPostAsAssociations');
    expect(src('lib/components/posts/CreatePostForm.svelte')).toContain('listPostAsAssociations');
  });
});

describe('the association routes', () => {
  it('tells the page from the hub, a section and the creation page', () => {
    expect(isAssociationPage('/associations/bde-emse')).toBe(true);
    expect(isAssociationPage('/associations/bde-emse/')).toBe(true);
    expect(isAssociationPage('/associations/new')).toBe(false);
    expect(isAssociationPage('/associations')).toBe(false);
    expect(isAssociationPage('/associations/bde-emse/members')).toBe(false);
    expect(isAssociationPage('/lists/liste-x')).toBe(false);
    expect(isAssociationManagementHub('/associations/bde-emse/edit')).toBe(true);
    expect(isAssociationManagementHub('/associations/bde-emse/edit/members')).toBe(false);
    expect(isAssociationManagementHub('/associations/bde-emse')).toBe(false);
  });
});

describe('replay from Settings', () => {
  it('the association helps, bound to one route, declare no replay', () => {
    for (const g of [associationShopHint, associationManageHint, associationManageHubHint]) {
      expect(g.replay, g.id).toBeUndefined();
    }
  });
});

describe('the publish-as text is valid on both layouts', () => {
  it('names the picker and says nothing about a tap, a click or a message', () => {
    const fr = JSON.parse(src('../messages/fr.json')) as Record<string, string>;
    const en = JSON.parse(src('../messages/en.json')) as Record<string, string>;
    const key = 'guide_hint_post_as_body';
    // The anchor is the phone "+" AND the desktop "Publier" button: no gesture, no noun of the button.
    expect(fr[key]).toContain(fr.post_create_post_as_label);
    expect(en[key]).toContain(en.post_create_post_as_label);
    expect(fr[key]).not.toMatch(/touchez|cliquez|message|ici/i);
    expect(en[key]).not.toMatch(/\b(tap|click|here)\b/i);
  });

  it('is a plain message, not a per-layout value', () => {
    expect(postAsHint.steps[0].body).toBeTypeOf('function');
    expect('byLayout' in (postAsHint.steps[0].body as object)).toBe(false);
  });
});
