/**
 * THE "WHAT'S NEW" MECHANISM AND THE HINT PUT-BACK, over test declarations: no what's-new ships in
 * this batch (the 1.6.4 news is written when 1.6.4's content is known), so the mechanism is proved
 * on made-up ids, cast to `HelpId` - the allowlist only holds ids that exist.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { GuideEngine, type GuideEnvironment } from './guideEngine.svelte';
import { NEWS_MAX_ITEMS, type GuideDefinition, type GuideLayout } from './guideTypes';
import type { HelpId } from './helpIds';
import { GUIDES, NO_NEWS_FOR } from './guides';
import { welcomeTour } from './guides/welcomeTour';
import {
  baseVersionId,
  declaredNewsFromSource,
  newsMismatch,
  storeNotesVersion,
} from './newsDeclaration';

vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: () => {} } }));

/** The length cap of one news item, French or English (owner, 2026-12-09: one short line). */
const NEWS_ITEM_MAX_CHARS = 60;

const PHONE: GuideLayout = { phone: true, swipe: true, nativeTabBar: false };
const text = () => 'x';
const step = (id: string) => ({ id, anchor: 'a', title: text, body: text });

const news = (version: string): GuideDefinition => ({
  id: `whats-new-${version}` as HelpId,
  kind: 'hint',
  news: true,
  appliesTo: (p) => p === '/posts',
  steps: [step('only')],
});
const tour: GuideDefinition = {
  id: 'welcome-tour',
  kind: 'tour',
  supersedesNews: true,
  appliesTo: (p) => p === '/posts',
  steps: [step('one')],
};

function harness(guides: GuideDefinition[], seen: HelpId[] = []) {
  const seenSet = new Set<HelpId>(seen);
  const env: GuideEnvironment = {
    layout: () => PHONE,
    isAnchorRendered: () => true,
    isSeen: (id) => seenSet.has(id),
    seenReady: () => true,
    markSeen: (id) => seenSet.add(id),
    situation: () => 's',
  };
  return { engine: new GuideEngine(guides, env), seen: seenSet };
}

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(resolve(here, '../../../package.json'), 'utf8')) as {
  version: string;
};
const storeNotes = readFileSync(resolve(here, '../../../../store/whats-new.txt'), 'utf8');

describe("what's new is declared for THIS version only", () => {
  /**
   * The base version the news must name. The release's news gate runs BEFORE the bump writes
   * package.json, so the news (and the store notes) of the next version legitimately land while the
   * package still names the previous one: in that window the store notes' version is the target.
   * Never ahead of it: a package newer than the notes is stale notes.
   */
  const newsBase = (): string => {
    const notes = storeNotesVersion(storeNotes) as string;
    const num = (v: string) => v.replace(/-.*$/, '').split('.').map(Number);
    const [a, b] = [num(pkg.version), num(notes)];
    const ahead = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    expect(
      ahead,
      `package ${pkg.version} is ahead of the store notes ${notes}`
    ).toBeLessThanOrEqual(0);
    return baseVersionId(notes);
  };

  it('follows the store notes: the declared news names the version of store/whats-new.txt', () => {
    const notesVersion = storeNotesVersion(storeNotes);
    expect(notesVersion, 'store/whats-new.txt needs a first line "version: X.Y.Z"').not.toBeNull();
    const ids = GUIDES.filter((g) => g.news).map((g) => g.id as string);
    expect(
      newsMismatch(ids, NO_NEWS_FOR, notesVersion as string),
      `store/whats-new.txt is for ${notesVersion}: move the what's-new guide (or NO_NEWS_FOR) with it`
    ).toBeNull();
  });

  it('bites: a news of the previous version fails against the new store notes', () => {
    expect(storeNotesVersion('version: 1.11.2\nNouveau :\n- x')).toBe('1.11.2');
    expect(newsMismatch(['whats-new-1-11-1'], null, '1.11.2')).not.toBeNull();
    expect(newsMismatch(['whats-new-1-11-2', 'whats-new-1-11-2-mail'], null, '1.11.2')).toBeNull();
    expect(newsMismatch([], '1.11.1', '1.11.2')).not.toBeNull();
    expect(newsMismatch([], '1.11.2', '1.11.2')).toBeNull();
  });

  it('the release gate reads the same declarations as the runtime guides', () => {
    // news-gate.mjs cannot import the guides, so it scans their source: that scan must agree with GUIDES.
    const dir = resolve(here, 'guides');
    const sources = readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => readFileSync(resolve(dir, f), 'utf8'));
    const scanned = declaredNewsFromSource(sources, readFileSync(resolve(dir, 'index.ts'), 'utf8'));
    expect(scanned.ids).toEqual(
      GUIDES.filter((g) => g.news)
        .map((g) => g.id as string)
        .sort()
    );
    expect(scanned.noNewsFor).toBe(NO_NEWS_FOR);
  });

  it('names the base version of frontend/package.json in every declared id', () => {
    for (const g of GUIDES.filter((x) => x.news)) {
      // A version's news may be split in two ids: the general one, and `-mail` for a step that waits
      // on a server mode (guides/whatsNew1123.ts).
      expect(g.id.replace(/-mail$/, ''), `${g.id} is stale for app ${pkg.version}`).toBe(
        `whats-new-${newsBase()}`
      );
    }
  });

  it('declares exactly the general id, or the general id plus its -mail twin, or NO_NEWS_FOR', () => {
    const base = `whats-new-${newsBase()}`;
    const ids = GUIDES.filter((g) => g.news)
      .map((g) => g.id as string)
      .sort();
    if (ids.length === 0) {
      // "No news this version" is a DECLARATION naming the version, never an accident.
      expect(NO_NEWS_FOR, `no news for ${pkg.version}: declare NO_NEWS_FOR`).toBe(
        pkg.version.replace(/-.*$/, '')
      );
    } else {
      expect(NO_NEWS_FOR).toBeNull();
      expect([[base], [base, `${base}-mail`]]).toContainEqual(ids);
    }
    expect(baseVersionId('1.6.4-alpha.3')).toBe('1-6-4');
    expect(baseVersionId('1.6.4')).toBe('1-6-4');
  });

  it('lists at most 3 items per news step, no paragraph', () => {
    for (const g of GUIDES.filter((x) => x.news)) {
      for (const s of g.steps) {
        expect(s.body, `${g.id}/${s.id}: news is items, never a paragraph`).toBeUndefined();
        const items = s.items ?? [];
        expect(items.length).toBeGreaterThan(0);
        expect(items.length).toBeLessThanOrEqual(NEWS_MAX_ITEMS);
        for (const item of items) {
          expect(item.text(), `${g.id}: an item needs a text`).toBeTruthy();
        }
      }
    }
  });

  it('gives every step of every guide a body or news items, never nothing', () => {
    for (const g of GUIDES) {
      for (const s of g.steps) {
        expect(s.body !== undefined || (s.items?.length ?? 0) > 0, `${g.id}/${s.id} is empty`).toBe(
          true
        );
      }
    }
  });

  it('keeps every news item message within the cap, in both languages, and no paragraph key', () => {
    for (const lang of ['fr', 'en']) {
      const msgs = JSON.parse(
        readFileSync(resolve(here, `../../../messages/${lang}.json`), 'utf8')
      ) as Record<string, string>;
      const perVersion = new Map<string, number>();
      for (const [key, value] of Object.entries(msgs)) {
        expect(key, `${lang}: a paragraph key came back`).not.toMatch(/^guide_news_\d+_body/);
        const item = /^guide_news_(\d+)_item_/.exec(key);
        if (!item) continue;
        perVersion.set(item[1], (perVersion.get(item[1]) ?? 0) + 1);
        expect(value.length, `${lang}: ${key} is too long`).toBeLessThanOrEqual(
          NEWS_ITEM_MAX_CHARS
        );
      }
      for (const [version, count] of perVersion) {
        expect(count, `${lang}: news ${version}`).toBeLessThanOrEqual(NEWS_MAX_ITEMS);
      }
    }
  });

  it('marks the tour as superseding the news, by derivation (no literal list)', () => {
    expect(welcomeTour.supersedesNews).toBe(true);
  });
});

describe("the 'what's new' engine rules", () => {
  it('offers an existing account the news once, and nothing more once it is seen', () => {
    const v = harness([tour, news('1-6-4')], ['welcome-tour']);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-6-4');
    v.engine.end('finished');
    expect(v.seen.has('whats-new-1-6-4' as HelpId)).toBe(true);
    // The next visit: the account has seen the current news, so nothing starts.
    const next = harness([tour, news('1-6-4')], [...v.seen]);
    next.engine.consider(true, '/posts');
    expect(next.engine.view).toBeNull();
  });

  it("offers a new version's news once, to an account that saw the previous one", () => {
    const v = harness([tour, news('1-6-5')], ['welcome-tour', 'whats-new-1-6-4' as HelpId]);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('whats-new-1-6-5');
    v.engine.end('skipped');
    const next = harness([tour, news('1-6-5')], [...v.seen]);
    next.engine.consider(true, '/posts');
    expect(next.engine.view).toBeNull();
  });

  it('never offers the news to an account that has not met the tour', () => {
    const v = harness([news('1-6-4')]);
    v.engine.consider(true, '/posts');
    expect(v.engine.view).toBeNull();
  });

  it('records EVERY declared news with the tour met for the first time, and not on a replay', () => {
    const v = harness([tour, news('1-6-4')]);
    v.engine.consider(true, '/posts');
    expect(v.engine.activeId).toBe('welcome-tour');
    v.engine.end('skipped');
    expect(v.seen.has('whats-new-1-6-4' as HelpId)).toBe(true);
    const replay = harness([tour, news('1-6-4')], ['welcome-tour']);
    replay.engine.request('welcome-tour');
    replay.engine.consider(true, '/posts');
    replay.engine.end('finished');
    expect(replay.seen.has('whats-new-1-6-4' as HelpId)).toBe(false);
  });

  it('never runs on the same visit as another help', () => {
    const v = harness([tour, news('1-6-4')], ['welcome-tour']);
    v.engine.consider(true, '/posts');
    v.engine.end('finished');
    v.engine.consider(true, '/posts');
    expect(v.engine.view).toBeNull();
  });
});

describe('a hint left by navigation before its last step', () => {
  const twoSteps: GuideDefinition = {
    id: 'hint-feed-tabs',
    kind: 'hint',
    appliesTo: (p) => p === '/posts',
    steps: [step('one'), step('two')],
  };

  it('is put back unseen, not recorded', () => {
    const v = harness([twoSteps]);
    v.engine.consider(true, '/posts');
    v.engine.end('navigation');
    expect(v.seen.has('hint-feed-tabs')).toBe(false);
  });

  it('is recorded when left on its last step, or finished or skipped on an early one', () => {
    for (const how of ['last-nav', 'skip'] as const) {
      const v = harness([twoSteps]);
      v.engine.consider(true, '/posts');
      if (how === 'last-nav') {
        v.engine.next();
        v.engine.end('navigation');
      } else {
        v.engine.end('skipped');
      }
      expect(v.seen.has('hint-feed-tabs')).toBe(true);
    }
  });
});
