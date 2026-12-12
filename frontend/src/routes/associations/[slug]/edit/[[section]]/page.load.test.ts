/**
 * The `?section=` links written before sections became route segments keep working, and so do the
 * segments of the 13-section hub (owner, 2026-12-09): a notification already in someone's list, the
 * "create a form" return and the post-creation landing.
 */
import { it, expect } from 'vitest';
import { LEGACY_EDIT_SECTIONS } from '$lib/associations/editSections';
import { load } from './+page';
import { load as loadList } from '../../../../lists/[slug]/edit/[[section]]/+page';

type Args = Parameters<typeof load>[0];
function run(slug: string, section: string | undefined, search = ''): unknown {
  try {
    return load({
      params: { slug, section },
      url: new URL(`http://x/associations/${slug}/edit${search}`),
    } as unknown as Args);
  } catch (e) {
    return e;
  }
}

function runList(slug: string, section: string | undefined): unknown {
  try {
    return loadList({ params: { slug, section } } as unknown as Parameters<typeof loadList>[0]);
  } catch (e) {
    return e;
  }
}

it('redirects ?section=republications to the collaborations segment', () => {
  expect(run('bde', undefined, '?section=republications')).toMatchObject({
    status: 307,
    location: '/associations/bde/edit/collaborations',
  });
});

it('redirects every OLD segment and query value to the section it moved to', () => {
  expect(Object.keys(LEGACY_EDIT_SECTIONS).sort()).toEqual(
    [
      'achats',
      'audience',
      'cotisations',
      'danger',
      'delegation',
      'formulaires',
      'payments',
      'republications',
      'reservations',
    ].sort()
  );
  for (const [old, now] of Object.entries(LEGACY_EDIT_SECTIONS)) {
    expect(run('bde', old), old).toMatchObject({
      status: 307,
      location: `/associations/bde/edit/${now}`,
    });
    expect(run('bde', undefined, `?section=${old}`), old).toMatchObject({
      location: `/associations/bde/edit/${now}`,
    });
    expect(runList('liste', old), old).toMatchObject({
      status: 307,
      location: `/lists/liste/edit/${now}`,
    });
  }
});

it('redirects an unknown ?section= and an unknown segment to the hub', () => {
  expect(run('bde', undefined, '?section=nope')).toMatchObject({
    location: '/associations/bde/edit',
  });
  expect(run('bde', 'nope')).toMatchObject({ location: '/associations/bde/edit' });
  expect(runList('liste', 'nope')).toMatchObject({ location: '/lists/liste/edit' });
});

it('lets the hub and a known segment through', () => {
  expect(run('bde', undefined)).toEqual({});
  expect(run('bde', 'members')).toEqual({});
  expect(run('bde', 'collaborations')).toEqual({});
  expect(runList('liste', 'shop')).toEqual({});
});
