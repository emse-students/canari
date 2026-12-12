import { resolveConversationListPresentation } from './conversations';

const ME = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const PEER = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const GROUP = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

describe('resolveConversationListPresentation', () => {
  it('keeps direct type when conv.name is only the peer UUID', () => {
    const pres = resolveConversationListPresentation(
      {
        nameAt: null,
        id: GROUP,
        name: PEER,
        contactName: PEER,
        conversationType: 'direct',
        directPeerId: PEER,
        metaName: `${ME}::${PEER}`,
      },
      ME
    );
    expect(pres.conversationType).toBe('direct');
    expect(pres.contactId).toBe(PEER);
    expect(pres.displayName).not.toContain('::');
  });

  it('does not surface canonical direct keys as display names', () => {
    const pres = resolveConversationListPresentation(
      {
        nameAt: null,
        id: GROUP,
        name: `${ME}::${PEER}`,
        contactName: PEER,
        conversationType: 'direct',
        directPeerId: PEER,
      },
      ME
    );
    expect(pres.conversationType).toBe('direct');
    expect(pres.contactId).toBe(PEER);
    expect(pres.displayName).not.toContain('::');
  });

  it('reports an unresolved display name as a placeholder, not as a name', () => {
    // The peer's profile has never been fetched, so nothing can be known synchronously. Returning
    // a label with no way to tell it apart from a real name is what made the whole DM list read
    // "Utilisateur inconnu" after any client-side navigation: the placeholder is non-empty, so the
    // tile preferred it over the name it had itself resolved asynchronously.
    const pres = resolveConversationListPresentation(
      {
        nameAt: null,
        id: GROUP,
        name: `${ME}::${PEER}`,
        contactName: PEER,
        conversationType: 'direct',
        directPeerId: PEER,
      },
      ME
    );
    expect(pres.displayNameResolved).toBe(false);
    expect(pres.displayName).toBeTruthy();
  });

  it('reports a previously resolved label as resolved', () => {
    // `fallbackDisplayName` is a name this row already carried, so it is an answer rather than a
    // placeholder even though the module cache is cold in this process.
    const pres = resolveConversationListPresentation(
      {
        nameAt: null,
        id: GROUP,
        name: `${ME}::${PEER}`,
        contactName: PEER,
        conversationType: 'direct',
        directPeerId: PEER,
        fallbackDisplayName: 'Camille VAN DUPONT',
      },
      ME
    );
    expect(pres.displayNameResolved).toBe(true);
    expect(pres.displayName).toBe('Camille VAN DUPONT');
  });

  it('treats a group name as resolved', () => {
    const pres = resolveConversationListPresentation(
      {
        id: GROUP,
        name: 'Bureau des eleves',
        contactName: GROUP,
        conversationType: 'group',
        nameAt: null,
      },
      ME
    );
    expect(pres.displayNameResolved).toBe(true);
  });

  it('does not surface a channel_<uuid> conversation id as a display name', () => {
    // A community's channel name syncs after the row is created; until it does, `name` still
    // holds the raw `channel_<uuid>` conversation id. That id must read as unresolved, exactly
    // like a bare group UUID does, rather than being shown verbatim (as it was in a push
    // notification title built from this same presentation).
    const channelId = `channel_${GROUP}`;
    const pres = resolveConversationListPresentation(
      {
        id: channelId,
        name: channelId,
        contactName: channelId,
        conversationType: 'channel',
        nameAt: null,
      },
      ME
    );
    expect(pres.displayName).not.toBe(channelId);
  });

  it('does not throw when direct metadata is incomplete during reload', () => {
    const pres = resolveConversationListPresentation(
      {
        nameAt: null,
        id: GROUP,
        name: '',
        contactName: '',
        conversationType: 'direct',
      },
      ME
    );
    expect(pres.conversationType).toBe('group');
    expect(pres.contactId).toBe(GROUP);
  });
});
