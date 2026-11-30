// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadLocalDraft, saveLocalDraft } from '$lib/utils/localDraft';
import {
  ASSOCIATION_CREATE_DRAFT_KIND,
  associationEditDraftOf,
  differsFromSaved,
  readAssociationEditDraft,
} from './associationFormDraft';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  localStorage.setItem('canari_saved_user', 'user-a');
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the association form draft', () => {
  const saved = associationEditDraftOf({
    name: 'BDE',
    description: '',
    contactEmail: '',
    promo: '',
  });

  it('differs from the saved values only when something was typed', () => {
    expect(differsFromSaved({ ...saved }, saved)).toBe(false);
    expect(differsFromSaved({ ...saved, description: 'We organise' }, saved)).toBe(true);
  });

  it('a reload restores what was typed, and a foreign value is refused', () => {
    const typed = associationEditDraftOf({
      name: 'Liste',
      description: 'd',
      contactEmail: 'a@b.fr',
      promo: 2029,
    });
    saveLocalDraft(ASSOCIATION_CREATE_DRAFT_KIND, 'list', typed);
    expect(loadLocalDraft(ASSOCIATION_CREATE_DRAFT_KIND, 'list', readAssociationEditDraft)).toEqual(
      typed
    );
    saveLocalDraft(ASSOCIATION_CREATE_DRAFT_KIND, 'list', { name: 3 });
    expect(
      loadLocalDraft(ASSOCIATION_CREATE_DRAFT_KIND, 'list', readAssociationEditDraft)
    ).toBeNull();
  });
});
