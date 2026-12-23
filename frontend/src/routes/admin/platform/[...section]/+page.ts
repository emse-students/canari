import { redirect } from '@sveltejs/kit';
import { parsePlatformSection } from '$lib/admin/platformSections';
import type { PageLoad } from './$types';

/** An unknown section name (a typo, an old link) lands on the hub, never on an empty page. */
export const load: PageLoad = ({ params }) => {
  const section = parsePlatformSection(params.section);
  if (!section) {
    console.debug(`[ADMIN] unknown platform section "${params.section}", back to the hub`);
    redirect(307, '/admin/platform');
  }
  return { section };
};
