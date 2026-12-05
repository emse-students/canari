import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLocale, setLocale } from '$lib/paraglide/runtime';
import {
  matchesSelfConversationAlias,
  resetSelfTitleNameAskForTests,
  selfConversationLabels,
  selfConversationTitle,
} from './conversations';
import { rankByLabels } from '$lib/search/rank';
import { resolveUserDisplayName } from '$lib/utils/users/displayName';
import { m } from '$lib/paraglide/messages';
import { flushMacrotask } from '../../../test/flush';

vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveUserDisplayName: vi.fn(async () => null),
}));
import { missingPeerNameIds, shareCandidates } from '$lib/sharing/shareDestinations';
import { notificationGroupName } from '$lib/utils/nativeNotification';

const ME = 'b2'.repeat(32);
const initial = getLocale();
afterEach(() => setLocale(initial, { reload: false }));

describe('the title of "Mes notes" - the own name and a localized suffix', () => {
  it.each(['fr', 'en'] as const)('ends with the suffix and names the account in %s', (locale) => {
    setLocale(locale, { reload: false });
    const title = selfConversationTitle('Camille DUPONT', ME);
    expect(title).toBe('Camille DUPONT (Notes)');
    expect(title.endsWith(' (Notes)')).toBe(true);
    expect(title).not.toContain('Mes notes');
    // the notification names the conversation with the same shape as the row
    expect(notificationGroupName('self', '', '', null, ME).endsWith(' (Notes)')).toBe(true);
  });
});

/** Whether the universal search's Discussions section finds "Mes notes" titled `title` for `q`. */
function selfFound(title: string, q: string): boolean {
  return rankByLabels([title], q, (t) => selfConversationLabels(t)).length === 1;
}

describe('the search of "Mes notes"', () => {
  it.each(['fr', 'en'] as const)(
    'still answers to the old words in %s, accents folded',
    (locale) => {
      setLocale(locale, { reload: false });
      for (const q of ['notes', 'Mes notes', 'my notes', 'NOTE']) {
        expect(matchesSelfConversationAlias(q)).toBe(true);
        expect(selfFound('Camille DUPONT (Notes)', q)).toBe(true);
      }
      expect(matchesSelfConversationAlias('budget')).toBe(false);
      expect(matchesSelfConversationAlias('  ')).toBe(false);
    }
  );

  it('is found by any part of the own name, like a person', () => {
    expect(selfFound('Camille DUPONT (Notes)', 'camille')).toBe(true);
    expect(selfFound('Camille DUPONT (Notes)', 'dupont')).toBe(true);
    expect(selfFound('Camille DUPONT (Notes)', 'zzz')).toBe(false);
  });
});

describe('the pickers title "Mes notes" with the own name once it arrives', () => {
  const convo = { id: 'g-self', name: '', conversationType: 'self', lifecycle: 'active' } as never;
  const input = (peerNames: Record<string, string>) => ({
    conversations: [['k', convo]] as [string, never][],
    currentUserId: ME,
    workspaces: [],
    peerNames,
    query: 'zoe',
    order: 'recent' as const,
  });

  it('asks for the own name like a peer, and the late answer makes the row findable', () => {
    expect(missingPeerNameIds([['k', convo]], ME)).toEqual([ME]);
    expect(shareCandidates(input({}))).toEqual([]);
    // accents fold on both sides, like the sidebar
    expect(shareCandidates({ ...input({ [ME]: 'Zoé MARTIN' }), query: 'zoe' })).toHaveLength(1);
    const rows = shareCandidates(input({ [ME]: 'Zoe MARTIN' }));
    expect(rows.map((r) => r.label)).toEqual(['Zoe MARTIN (Notes)']);
  });
});

describe('"Mes notes" without a real own name', () => {
  it('never doubles the suffix nor builds " (Notes)" from an empty first frame', () => {
    const title = selfConversationTitle('', ME);
    expect(title.startsWith(' ')).toBe(false);
    expect(title.match(/\(Notes\)/g)).toHaveLength(1);
  });

  /**
   * A DRAW BEFORE THE PROFILE IS A LOADING MOMENT, NOT A DEFECT (owner web log `1.8.3`: two W lines,
   * each followed by the name resolving). Only the profile's ANSWER can say the name is missing.
   */
  it('says nothing while the own profile is still on its way, or once it brings a name', async () => {
    resetSelfTitleNameAskForTests();
    vi.mocked(resolveUserDisplayName).mockResolvedValueOnce('Camille DUPONT');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    selfConversationTitle('', ME);
    selfConversationTitle('', ME);
    await flushMacrotask();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('[SELF]'))).toHaveLength(0);
    expect(resolveUserDisplayName).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('warns once when the own profile answers with no name, however many titles are built', async () => {
    resetSelfTitleNameAskForTests();
    vi.mocked(resolveUserDisplayName).mockResolvedValueOnce(m.user_unknown_label());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    selfConversationTitle('', ME);
    selfConversationTitle('', ME);
    await flushMacrotask();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('[SELF]'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('a one-letter query does not surface the row through its aliases', () => {
    expect(matchesSelfConversationAlias('n')).toBe(false);
    expect(matchesSelfConversationAlias('no')).toBe(true);
  });

  it('is withheld from the pickers until the own name is known', () => {
    const convo = {
      id: 'g-self',
      name: '',
      conversationType: 'self',
      lifecycle: 'active',
    } as never;
    const rows = shareCandidates({
      conversations: [['k', convo]],
      currentUserId: ME,
      workspaces: [],
      peerNames: {},
      query: '',
      order: 'recent',
    });
    expect(rows).toEqual([]);
  });
});
