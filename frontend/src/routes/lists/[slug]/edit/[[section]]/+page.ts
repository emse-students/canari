import { redirect } from '@sveltejs/kit';
import {
  editSectionHref,
  parseEditSection,
  resolveEditSection,
} from '$lib/associations/editSections';
import type { PageLoad } from './$types';

/**
 * A list's management area is a hub of sections (`EDIT_SECTIONS_BY_KIND.list`), each a route
 * segment. An OLD segment (`republications`, `payments`, ...) redirects to the section it moved to
 * (`LEGACY_EDIT_SECTIONS`), an unknown one lands on the hub; whether the reader may open a known
 * one is decided by the page once the roster is loaded.
 */
export const load: PageLoad = ({ params }) => {
  const slug = decodeURIComponent(params.slug ?? '');
  if (params.section && !parseEditSection(params.section)) {
    redirect(307, editSectionHref(slug, resolveEditSection(params.section), '/lists'));
  }
  return {};
};
