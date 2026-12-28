import { m } from '$lib/paraglide/messages';
import { campusLabel, formationLabel } from '$lib/profile/miconnectProfile';
import type { CarteSpace } from '$lib/associations/api';

/**
 * A map's space in words: "ICM - Saint-Étienne". Both names come from the grid the platform admin edits.
 */
export function carteSpaceLabel(space: Pick<CarteSpace, 'formation' | 'campus'>): string {
  return m.carte_space_option({
    formation: formationLabel(space.formation),
    campus: campusLabel(space.campus),
  });
}
