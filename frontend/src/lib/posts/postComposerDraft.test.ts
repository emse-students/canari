// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { newPollOption } from './pollDraft';
import {
  composerAllowsReel,
  clearPostComposerDraft,
  forgetPostComposerMedia,
  heldPostComposerMedia,
  holdPostComposerMedia,
  restorePostComposerMedia,
  type ComposerMediaRestoreBlock,
  postComposerDraftKey,
  emptyPostComposerDraft,
  isPostComposerDraftWorthKeeping,
  loadPostComposerDraft,
  savePostComposerDraft,
  withoutAbandonedAttachments,
} from './postComposerDraft';

/** Signs `id` in the way `getSavedUserId` reads it. */
function signIn(id: string): void {
  localStorage.setItem('canari_saved_user', id);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  signIn('user-a');
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('withoutAbandonedAttachments', () => {
  it('drops a poll toggle whose card holds nothing', () => {
    const draft = { ...emptyPostComposerDraft('hello'), includePoll: true };
    expect(withoutAbandonedAttachments(draft).includePoll).toBe(false);
  });

  it('keeps a poll with a question, or with one option written', () => {
    const withQuestion = {
      ...emptyPostComposerDraft(),
      includePoll: true,
      pollQuestion: 'Quand ?',
    };
    expect(withoutAbandonedAttachments(withQuestion).includePoll).toBe(true);
    const withOption = {
      ...emptyPostComposerDraft(),
      includePoll: true,
      pollOptions: [newPollOption(''), newPollOption('Lundi')],
    };
    expect(withoutAbandonedAttachments(withOption).includePoll).toBe(true);
  });

  it('drops a form toggle with no form chosen - the one an account without forms can never satisfy', () => {
    const draft = { ...emptyPostComposerDraft('hello'), includeForm: true, selectedFormId: '' };
    expect(withoutAbandonedAttachments(draft).includeForm).toBe(false);
  });

  it('keeps a form toggle with a form chosen', () => {
    const draft = { ...emptyPostComposerDraft(), includeForm: true, selectedFormId: 'f1' };
    expect(withoutAbandonedAttachments(draft).includeForm).toBe(true);
  });
});

describe('isPostComposerDraftWorthKeeping', () => {
  it('keeps text or a live attachment, and nothing else', () => {
    expect(isPostComposerDraftWorthKeeping(emptyPostComposerDraft())).toBe(false);
    expect(isPostComposerDraftWorthKeeping(emptyPostComposerDraft('  '))).toBe(false);
    expect(isPostComposerDraftWorthKeeping(emptyPostComposerDraft('x'))).toBe(true);
    expect(
      isPostComposerDraftWorthKeeping({ ...emptyPostComposerDraft(), includeForm: true })
    ).toBe(true);
  });
});

describe('loadPostComposerDraft', () => {
  it('restores the text without an abandoned toggle', () => {
    savePostComposerDraft({
      ...emptyPostComposerDraft('mon post'),
      includePoll: true,
      includeForm: true,
    });
    const restored = loadPostComposerDraft();
    expect(restored?.markdown).toBe('mon post');
    expect(restored?.includePoll).toBe(false);
    expect(restored?.includeForm).toBe(false);
  });

  it('restores nothing when the abandoned toggles were all the draft held', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    savePostComposerDraft({ ...emptyPostComposerDraft(), includeForm: true });
    expect(localStorage.getItem(postComposerDraftKey('user-a'))).not.toBeNull();
    expect(loadPostComposerDraft()).toBeNull();
  });

  it('restores a poll the reader had started', () => {
    savePostComposerDraft({ ...emptyPostComposerDraft(), includePoll: true, pollQuestion: 'Où ?' });
    expect(loadPostComposerDraft()?.includePoll).toBe(true);
  });
});

describe('a draft is owned by the account that wrote it', () => {
  it('is invisible to another account on the same device, and survives for its author', () => {
    savePostComposerDraft(emptyPostComposerDraft("le texte d'Alice"));
    signIn('user-b');
    expect(loadPostComposerDraft()).toBeNull();
    signIn('user-a');
    expect(loadPostComposerDraft()?.markdown).toBe("le texte d'Alice");
  });

  it('clears only the signed-in account draft', () => {
    savePostComposerDraft(emptyPostComposerDraft('a'));
    signIn('user-b');
    savePostComposerDraft(emptyPostComposerDraft('b'));
    clearPostComposerDraft();
    expect(loadPostComposerDraft()).toBeNull();
    signIn('user-a');
    expect(loadPostComposerDraft()?.markdown).toBe('a');
  });

  it('drops the old device-global drafts instead of adopting them', () => {
    localStorage.setItem(
      'canari_post_composer_draft',
      JSON.stringify(emptyPostComposerDraft('orphelin'))
    );
    localStorage.setItem('canari_post_draft', 'ancien');
    expect(loadPostComposerDraft()).toBeNull();
    expect(localStorage.getItem('canari_post_composer_draft')).toBeNull();
    expect(localStorage.getItem('canari_post_draft')).toBeNull();
  });

  it('touches nothing while nobody is signed in', () => {
    localStorage.removeItem('canari_saved_user');
    savePostComposerDraft(emptyPostComposerDraft('x'));
    expect(loadPostComposerDraft()).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});

describe('composerAllowsReel (review of #2124: what a reel cannot carry keeps the video on the post)', () => {
  const none = {
    scheduledAt: '',
    includePoll: false,
    includeForm: false,
    linkedCalendarEventId: '',
  };

  it('a composer with none of them set lets a filmed video become a CanaReel', () => {
    expect(composerAllowsReel(none)).toBe(true);
  });

  it.each([
    ['a schedule', { scheduledAt: '2030-01-01T10:00' }],
    ['a poll', { includePoll: true }],
    ['a form', { includeForm: true }],
    ['a linked event', { linkedCalendarEventId: 'ev-1' }],
  ])('%s keeps the video attached to the post', (_, set) => {
    expect(composerAllowsReel({ ...none, ...set })).toBe(false);
  });
});

describe('the composer media device copy', () => {
  const pick = (name: string) => new File(['b'], name, { type: 'image/jpeg' });
  const open = () => null;

  /** Restores through the helper the way the composer does; the applied names, or null. */
  async function restore(blocked: () => ComposerMediaRestoreBlock | null = open) {
    let applied: string[] | null = null;
    await restorePostComposerMedia(blocked, (files) => (applied = files.map((f) => f.name)));
    return applied as string[] | null;
  }

  it('holds a pick durably, and a cold start restores it from the copy', async () => {
    signIn('media-cold');
    await restore();
    holdPostComposerMedia([pick('a.jpg')]);
    await restore(); // reads behind the queued write
    forgetPostComposerMedia(); // the process died: memory is gone, the device copy is not
    expect(heldPostComposerMedia()).toEqual([]);
    expect(await restore()).toEqual(['a.jpg']);
  });

  it('an empty list before the copy was read does not delete it (a composer not yet restored)', async () => {
    signIn('media-early');
    await restore();
    holdPostComposerMedia([pick('keep.jpg')]);
    await restore();
    forgetPostComposerMedia();
    holdPostComposerMedia([]); // the mounting composer's first effect, before its restore
    expect(await restore()).toEqual(['keep.jpg']);
  });

  it('an empty list after the copy was read deletes it (published, or the draft cleared)', async () => {
    signIn('media-clear');
    await restore();
    holdPostComposerMedia([pick('gone.jpg')]);
    holdPostComposerMedia([]);
    expect(await restore()).toBeNull();
  });

  it('a restore refused for a publish in progress keeps the copy through the publish`s empty hold', async () => {
    signIn('media-publishing');
    await restore();
    holdPostComposerMedia([pick('never-published.jpg')]);
    await restore();
    forgetPostComposerMedia();
    expect(await restore(() => 'publishing')).toBeNull();
    holdPostComposerMedia([]); // the publish clears its own list
    expect(await restore()).toEqual(['never-published.jpg']);
  });

  it('a restore landing after the composer was destroyed applies nothing', async () => {
    signIn('media-destroyed');
    await restore();
    holdPostComposerMedia([pick('late.jpg')]);
    await restore();
    forgetPostComposerMedia();
    expect(await restore(() => 'destroyed')).toBeNull();
    expect(await restore()).toEqual(['late.jpg']);
  });

  it('media picked meanwhile are never overwritten by the older copy', async () => {
    signIn('media-picked');
    await restore();
    holdPostComposerMedia([pick('old.jpg')]);
    await restore();
    forgetPostComposerMedia();
    expect(await restore(() => 'picked')).toBeNull();
  });
});
