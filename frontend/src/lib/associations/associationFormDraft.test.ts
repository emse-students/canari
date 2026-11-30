// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadLocalDraft, saveLocalDraft } from '$lib/utils/localDraft';
import {
  ASSOCIATION_CREATE_DRAFT_KIND,
  associationEditDraftOf,
  differsFromSaved,
  mergeAgainstServer,
  readAssociationEditDraftWithBase,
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

  it('lays a draft field over the server only while the server value is the one it was typed against', () => {
    const base = associationEditDraftOf({
      name: 'BDE',
      description: 'old',
      contactEmail: '',
      promo: '',
    });
    const draft = {
      base,
      values: { ...base, name: 'BDE 2', description: 'typed' },
    };
    // Another admin changed the description meanwhile: the name is restored, the description is not.
    const server = { ...base, description: 'newer, from another device' };
    const merged = mergeAgainstServer(draft, server);
    expect(merged.values.name).toBe('BDE 2');
    expect(merged.values.description).toBe('newer, from another device');
    expect(merged.restored).toBe(1);
    // Nothing changed on the server: everything typed is restored.
    expect(mergeAgainstServer(draft, base).restored).toBe(2);
    // A stored draft without its base is not this draft.
    expect(readAssociationEditDraftWithBase({ values: base })).toBeNull();
  });
});
