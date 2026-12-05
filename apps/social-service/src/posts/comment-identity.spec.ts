import {
  commentHideRights,
  commentIdentityOf,
  commentRights,
  publishesPost,
  mayRemoveAsModerator,
  mayRestoreComment,
  moderatesComment,
  serveComment,
  type AssociationCard,
  type CommentViewer,
} from './comment-identity';
import { pageComments } from './comment-page';

const CARD: AssociationCard = { id: 'asso-1', name: 'BDE', slug: 'bde', logoUrl: null };
const CARDS = new Map([[CARD.id, CARD]]);

const viewer = (over: Partial<CommentViewer> = {}): CommentViewer => ({
  viewerId: 'reader',
  isGlobalAdmin: false,
  isModerator: false,
  managedAssociationIds: new Set(),
  moderatedAssociationIds: new Set(),
  moderatedInstitutionIds: new Set(),
  ...over,
});

/** A BDE moderator of the post who also moderates what `asso-1` publishes (a club it governs). */
const governingModerator = (over: Partial<CommentViewer> = {}) =>
  viewer({ isModerator: true, moderatedAssociationIds: new Set(['asso-1']), ...over });

const ANON = { id: 'c1', userId: 'writer', anonymous: true, text: 'x' };
const ASSO = { id: 'c2', userId: 'writer', associationId: 'asso-1', text: 'x' };
const PLAIN = { id: 'c3', userId: 'writer', displayName: 'Ada', text: 'x' };
const POST = { authorId: 'post-author', associationId: null };

describe('an anonymous comment', () => {
  it('hides the account from an ordinary reader, the post author included', () => {
    for (const viewerId of ['reader', 'post-author']) {
      const out = serveComment(ANON, viewer({ viewerId }), POST, CARDS);
      expect(out.userId).toBeUndefined();
      expect(out.anonymous).toBe(true);
    }
  });

  it('shows the account to its writer, a moderator and a platform admin', () => {
    expect(serveComment(ANON, viewer({ viewerId: 'writer' }), POST, CARDS).userId).toBe('writer');
    expect(serveComment(ANON, viewer({ isModerator: true }), POST, CARDS).userId).toBe('writer');
    expect(serveComment(ANON, viewer({ isGlobalAdmin: true }), POST, CARDS).userId).toBe('writer');
  });

  it('says whether the writer is the post author, on a personal post only', () => {
    const byAuthor = { ...ANON, userId: 'post-author' };
    expect(serveComment(byAuthor, viewer(), POST, CARDS).byPostAuthor).toBe(true);
    expect(serveComment(ANON, viewer(), POST, CARDS).byPostAuthor).toBe(false);
    const assoPost = { authorId: 'post-author', associationId: 'asso-9' };
    expect(serveComment(byAuthor, viewer(), assoPost, CARDS)).not.toHaveProperty('byPostAuthor');
  });

  it('never carries a name even if a row had one', () => {
    const out = serveComment({ ...ANON, displayName: 'Leak' }, viewer(), POST, CARDS);
    expect(out).not.toHaveProperty('displayName');
  });
});

describe('an association comment', () => {
  it('serves the card and withholds the writer, the writer included', () => {
    const out = serveComment(ASSO, viewer({ viewerId: 'writer' }), POST, CARDS);
    expect(out.association).toEqual(CARD);
    expect(out.userId).toBeUndefined();
    expect(out).not.toHaveProperty('associationId');
  });

  it('shows the account to moderation of that association, and to the platform admin', () => {
    expect(serveComment(ASSO, governingModerator(), POST, CARDS).userId).toBe('writer');
    expect(serveComment(ASSO, viewer({ isGlobalAdmin: true }), POST, CARDS).userId).toBe('writer');
  });

  it("withholds the account from a post's moderator who does not moderate the publisher (owner, 2026-11-03)", () => {
    // An institution's or another BDE's comment: reading who wrote it is moderating it.
    expect(serveComment(ASSO, viewer({ isModerator: true }), POST, CARDS).userId).toBeUndefined();
  });
});

describe('commentRights', () => {
  it('lets every holder of the right edit and delete an association comment', () => {
    const holder = viewer({ viewerId: 'other', managedAssociationIds: new Set(['asso-1']) });
    expect(commentRights(ASSO, holder)).toEqual({ canEdit: true, canDelete: true });
    expect(commentRights(ASSO, viewer({ viewerId: 'writer' }))).toEqual({
      canEdit: false,
      canDelete: false,
    });
  });

  it('lets a platform admin delete an association comment, never edit it (owner, 2026-11-02)', () => {
    expect(commentRights(ASSO, viewer({ isGlobalAdmin: true }))).toEqual({
      canEdit: false,
      canDelete: true,
    });
    // An admin who holds POST_AS_ASSO there speaks for the association: they are its author.
    const holdingAdmin = viewer({
      isGlobalAdmin: true,
      managedAssociationIds: new Set(['asso-1']),
    });
    expect(commentRights(ASSO, holdingAdmin).canEdit).toBe(true);
  });

  it('lets a moderator of the post delete the comment of an association it governs, never edit it', () => {
    // The same answer as `POST /moderation/comments/:id/delete`, so the bin and the route agree.
    expect(commentRights(ASSO, governingModerator())).toEqual({
      canEdit: false,
      canDelete: true,
    });
    expect(commentRights(ASSO, viewer())).toEqual({ canEdit: false, canDelete: false });
  });

  it('refuses a moderator of the post the comment of an institution or another BDE (owner, 2026-11-03)', () => {
    // `asso-1` is not in the moderator's publisher set: only the platform admin moderates it.
    expect(commentRights(ASSO, viewer({ isModerator: true }))).toEqual({
      canEdit: false,
      canDelete: false,
    });
    // The publisher set is matched whatever the case the stored id is spelled in.
    const upper = { ...ASSO, associationId: 'ASSO-1' };
    expect(commentRights(upper, governingModerator()).canDelete).toBe(true);
  });

  it('judges the comment ITSELF: a protected reply does not shield it (lead, 2026-11-04)', () => {
    // The rights read the comment and the post's standing only - no reply list is even taken - so a
    // single served comment (a like, an edit, an add) carries the bin the route will honour.
    expect(commentRights(PLAIN, viewer({ isModerator: true })).canDelete).toBe(true);
    expect(moderatesComment(PLAIN, viewer({ isModerator: true }))).toBe(true);
    expect(moderatesComment(ASSO, viewer({ isModerator: true }))).toBe(false);
    expect(moderatesComment(ASSO, viewer({ isGlobalAdmin: true }))).toBe(true);
  });

  it('serves a tombstone to everyone alike: no author, no text, no control', () => {
    const tomb = {
      id: 't1',
      parentId: null,
      userId: 'writer',
      createdAt: '2026-11-04T00:00:00.000Z',
      text: '',
      removedByModeration: true,
    };
    for (const v of [viewer(), viewer({ viewerId: 'writer' }), viewer({ isGlobalAdmin: true })]) {
      const out = serveComment(tomb, v, POST, CARDS);
      expect(out).toEqual({
        id: 't1',
        parentId: null,
        createdAt: tomb.createdAt,
        text: '',
        likes: [],
        removedByModeration: true,
        canEdit: false,
        canDelete: false,
      });
    }
    // A moderator removing a subtree may take a tombstone it moderates; nobody else.
    expect(mayRemoveAsModerator(tomb, viewer({ isModerator: true }))).toBe(true);
    expect(mayRemoveAsModerator(tomb, viewer())).toBe(false);
  });

  it('lets a moderator delete an anonymous comment but never edit it', () => {
    expect(commentRights(ANON, viewer({ isModerator: true }))).toEqual({
      canEdit: false,
      canDelete: true,
    });
    expect(commentRights(ANON, viewer({ viewerId: 'writer' }))).toEqual({
      canEdit: true,
      canDelete: true,
    });
    expect(commentRights(ANON, viewer())).toEqual({ canEdit: false, canDelete: false });
  });

  it('lets the writer edit an ordinary comment, and the writer, an admin or a moderator delete it', () => {
    expect(commentRights(PLAIN, viewer({ viewerId: 'writer' }))).toEqual({
      canEdit: true,
      canDelete: true,
    });
    expect(commentRights(PLAIN, viewer({ isGlobalAdmin: true }))).toEqual({
      canEdit: false,
      canDelete: true,
    });
    // MODERATE deletes within its scope, as `POST /moderation/comments/:id/delete` does (2026-11-02).
    expect(commentRights(PLAIN, viewer({ isModerator: true }))).toEqual({
      canEdit: false,
      canDelete: true,
    });
    expect(commentRights(PLAIN, viewer())).toEqual({ canEdit: false, canDelete: false });
  });
});

describe("an institution's own moderator (owner, 2026-11-15, decision 4)", () => {
  /** MODERATE in institution `asso-1`, under a post it does not moderate. */
  const institutionModerator = (over: Partial<CommentViewer> = {}) =>
    viewer({ moderatedInstitutionIds: new Set(['asso-1']), ...over });

  it("deletes a comment in its institution's name wherever it sits, and sees its writer", () => {
    expect(commentRights(ASSO, institutionModerator())).toEqual({
      canEdit: false,
      canDelete: true,
    });
    expect(moderatesComment(ASSO, institutionModerator())).toBe(true);
    expect(serveComment(ASSO, institutionModerator(), POST, CARDS).userId).toBe('writer');
    // The id is compared lowercased, as the SQL answers it.
    const upper = { ...ASSO, associationId: 'ASSO-1' };
    expect(moderatesComment(upper, institutionModerator())).toBe(true);
  });

  it('reaches nothing else under a post it does not moderate', () => {
    expect(commentRights(PLAIN, institutionModerator())).toEqual({
      canEdit: false,
      canDelete: false,
    });
    expect(serveComment(ANON, institutionModerator(), POST, CARDS).userId).toBeUndefined();
    const club = { ...ASSO, associationId: 'club-1' };
    expect(moderatesComment(club, institutionModerator())).toBe(false);
  });
});

describe('commentIdentityOf', () => {
  it('makes the two exclusive, the association winning', () => {
    expect(commentIdentityOf({ anonymous: true, associationId: 'a' })).toEqual({
      anonymous: false,
      associationId: 'a',
    });
    expect(commentIdentityOf({ anonymous: true })).toEqual({
      anonymous: true,
      associationId: null,
    });
    expect(commentIdentityOf({})).toEqual({ anonymous: false, associationId: null });
  });
});

describe('a block and a masked comment', () => {
  it('does not hide an anonymous or association comment of a blocked account', () => {
    const all = [
      { id: 'a', userId: 'blocked', anonymous: true, parentId: null },
      { id: 'b', userId: 'blocked', associationId: 'asso-1', parentId: null },
      { id: 'c', userId: 'blocked', parentId: null },
    ];
    const page = pageComments(all, { blockedIds: ['blocked'], order: 'oldest' });
    expect(page.comments.map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('a hidden comment (decisions 5, 15 and 17 of the moderation authority)', () => {
  const HIDDEN = {
    ...PLAIN,
    text: 'secret words',
    likes: ['l1'],
    hidden: { by: 'author' as const, at: '2026-11-30T00:00:00.000Z' },
  };
  const publisher = (over: Partial<CommentViewer> = {}) =>
    viewer({ isPostPublisher: true, ...over });

  it('is served to an ordinary reader as a trace: no words, no writer, no likes, no control', () => {
    const out = serveComment(HIDDEN, viewer(), POST, CARDS);
    expect(out).toEqual({
      id: 'c3',
      parentId: null,
      createdAt: undefined,
      text: '',
      likes: [],
      hidden: true,
      hiddenBy: 'author',
      canEdit: false,
      canDelete: false,
      canHide: false,
      canRestore: false,
    });
    expect(JSON.stringify(out)).not.toContain('writer');
    expect(JSON.stringify(out)).not.toContain('Ada');
  });

  it('is read whole by the post publisher and by a moderator of the comment, who may restore it', () => {
    for (const v of [publisher(), governingModerator(), viewer({ isGlobalAdmin: true })]) {
      const out = serveComment(HIDDEN, v, POST, CARDS);
      expect(out.text).toBe('secret words');
      expect(out.hidden).toBe(true);
      expect(out.hiddenBy).toBe('author');
      expect(out.canRestore).toBe(true);
    }
  });

  it('is read whole by its writer, who is told nothing: no mark, no restore', () => {
    const out = serveComment(HIDDEN, viewer({ viewerId: 'writer' }), POST, CARDS);
    expect(out.text).toBe('secret words');
    expect(out).not.toHaveProperty('hidden');
    expect(out.canRestore).toBe(false);
  });

  it('keeps an anonymous writer anonymous even for the publisher who restores it', () => {
    const out = serveComment({ ...ANON, hidden: HIDDEN.hidden }, publisher(), POST, CARDS);
    expect(out.text).toBe('x');
    expect(out.userId).toBeUndefined();
  });

  it('does not reveal an association writer to the publisher either', () => {
    const out = serveComment({ ...ASSO, hidden: HIDDEN.hidden }, publisher(), POST, CARDS);
    expect(out.userId).toBeUndefined();
  });

  it('a moderator who does not moderate the comment publisher reads the trace (an institution comment)', () => {
    const out = serveComment(
      { ...ASSO, hidden: HIDDEN.hidden },
      viewer({ isModerator: true }),
      POST,
      CARDS
    );
    expect(out.text).toBe('');
    expect(out.canRestore).toBe(false);
  });
});

describe('an auto-hide (five reports) is restorable by the comment moderators only', () => {
  const REPORTED = {
    ...PLAIN,
    text: 'reported words',
    hidden: { by: 'reports' as const, at: '2026-11-30T00:00:00.000Z' },
  };

  it('is not restorable by the post publisher, who reads the trace', () => {
    const out = serveComment(REPORTED, viewer({ isPostPublisher: true }), POST, CARDS);
    expect(out.text).toBe('');
    expect(out.canRestore).toBe(false);
    expect(mayRestoreComment(REPORTED, viewer({ isPostPublisher: true }))).toBe(false);
  });

  it('is restorable by a moderator of the comment and by the platform admin, who read it whole', () => {
    for (const v of [governingModerator(), viewer({ isGlobalAdmin: true })]) {
      const out = serveComment(REPORTED, v, POST, CARDS);
      expect(out.text).toBe('reported words');
      expect(out.hiddenBy).toBe('reports');
      expect(out.canRestore).toBe(true);
      expect(mayRestoreComment(REPORTED, v)).toBe(true);
    }
  });

  it('a publisher own hide stays the publisher to undo, whatever the state is asked about', () => {
    const own = { ...PLAIN, hidden: { by: 'author' as const, at: 'x' } };
    expect(mayRestoreComment(own, viewer({ isPostPublisher: true }))).toBe(true);
    expect(mayRestoreComment(PLAIN, viewer())).toBe(false);
  });
});

describe('a hidden comment read by someone who blocked its writer is a trace, never the words', () => {
  const HIDDEN = { ...PLAIN, text: 'words', hidden: { by: 'author' as const, at: 'x' } };

  it('serves the trace to a publisher or moderator who has a block with the writer', () => {
    for (const base of [{ isPostPublisher: true }, { isGlobalAdmin: true }]) {
      const blocked = viewer({ ...base, blockedWriterIds: new Set([HIDDEN.userId as string]) });
      const out = serveComment(HIDDEN, blocked, POST, CARDS);
      expect(out.text).toBe('');
      expect(out.canRestore).toBe(false);
      expect(serveComment(HIDDEN, viewer(base), POST, CARDS).text).toBe('words');
    }
  });

  it('does not unmask an anonymous writer through a block: the filter never applied to it', () => {
    const anon = { ...ANON, hidden: { by: 'author' as const, at: 'x' } };
    const v = viewer({ isPostPublisher: true, blockedWriterIds: new Set([anon.userId as string]) });
    expect(serveComment(anon, v, POST, CARDS).text).toBe('x');
  });
});

describe('who may hide a comment: the post publisher, never on its own words', () => {
  const publisher = (over: Partial<CommentViewer> = {}) =>
    viewer({ viewerId: 'post-author', isPostPublisher: true, ...over });

  it('lets the publisher hide another person comment, never delete or edit it', () => {
    expect(commentHideRights(PLAIN, publisher()).canHide).toBe(true);
    expect(commentRights(PLAIN, publisher()).canDelete).toBe(false);
    expect(commentRights(PLAIN, publisher()).canEdit).toBe(false);
  });

  it('refuses an ordinary reader, a moderator and a platform admin as such', () => {
    for (const v of [viewer(), governingModerator(), viewer({ isGlobalAdmin: true })]) {
      expect(commentHideRights(PLAIN, v).canHide).toBe(false);
    }
  });

  it('leaves the publisher own comments, and those in the name of an association it holds, outside the hide', () => {
    expect(commentHideRights({ ...PLAIN, userId: 'post-author' }, publisher()).canHide).toBe(false);
    expect(
      commentHideRights(ASSO, publisher({ managedAssociationIds: new Set(['asso-1']) })).canHide
    ).toBe(false);
    // An association the publisher does not hold is another body's words: hideable.
    expect(commentHideRights(ASSO, publisher()).canHide).toBe(true);
  });

  it('hides an anonymous comment without learning its writer', () => {
    expect(commentHideRights(ANON, publisher()).canHide).toBe(true);
    expect(serveComment(ANON, publisher(), POST, CARDS).userId).toBeUndefined();
  });

  it('never hides a moderation tombstone, nor a comment already hidden', () => {
    expect(commentHideRights({ ...PLAIN, removedByModeration: true }, publisher()).canHide).toBe(
      false
    );
    const hidden = { ...PLAIN, hidden: { by: 'reports' as const, at: 'x' } };
    expect(commentHideRights(hidden, publisher()).canHide).toBe(false);
    expect(commentHideRights(hidden, publisher()).canRestore).toBe(false);
    // A publisher's own hide is theirs to undo; an auto-hide is not.
    const own = { ...PLAIN, hidden: { by: 'author' as const, at: 'x' } };
    expect(commentHideRights(own, publisher()).canRestore).toBe(true);
  });

  it('offers no restore on a comment that is not hidden', () => {
    expect(commentHideRights(PLAIN, publisher()).canRestore).toBe(false);
    expect(commentHideRights(PLAIN, viewer({ isGlobalAdmin: true })).canRestore).toBe(false);
  });
});

describe('publishesPost', () => {
  it('is the author of a personal post and a POST_AS_ASSO holder of an association post', () => {
    expect(publishesPost({ authorId: 'u', associationId: null }, 'u', new Set())).toBe(true);
    expect(publishesPost({ authorId: 'u', associationId: null }, 'v', new Set())).toBe(false);
    // An officer who wrote an association post is not its publisher unless they hold the flag.
    expect(publishesPost({ authorId: 'u', associationId: 'a' }, 'u', new Set())).toBe(false);
    expect(publishesPost({ authorId: 'u', associationId: 'a' }, 'v', new Set(['a']))).toBe(true);
    expect(publishesPost(undefined, 'u', new Set())).toBe(false);
    expect(publishesPost({ authorId: 'u' }, undefined, new Set())).toBe(false);
  });
});

describe('a hidden comment and the block filters', () => {
  it('is shown to a reader blocked with its writer, as a tombstone is: hiding it would answer who wrote it', () => {
    const hidden = { id: 'h', userId: 'blocked', hidden: { by: 'author' } };
    const all = [{ id: 'p', userId: 'other' }, hidden];
    expect(pageComments(all, { blockedIds: ['blocked'] }).comments.map((c) => c.id)).toEqual([
      'h',
      'p',
    ]);
  });
});
