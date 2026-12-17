import { CHARACTER_SIZES, type CanaquizCharacter, type CharacterField } from './character';

/** The slots a friend must not share with the player nor with the other friend. */
const DISTINCT: readonly CharacterField[] = [
  'skin',
  'hair',
  'hairColor',
  'hat',
  'outfit',
  'outfitColor',
];

/** The player's character moved `by` options along every distinct slot (wrapping), the accessory kept. */
function shifted(own: CanaquizCharacter, by: number): CanaquizCharacter {
  const next = { ...own };
  for (const field of DISTINCT) next[field] = (own[field] + by) % CHARACTER_SIZES[field];
  return next;
}

/**
 * TWO CHARACTERS THAT KEEP A PLAYER'S OWN COMPANY on a wide screen (the code screen): the friends differ
 * from the player AND from each other in skin, hair, hair colour, hat, outfit and outfit colour (one and
 * two options along each slot, every slot having at least three), so the default character never gets two
 * bald clones in the same uniform. Derived, never random, so a server render and a hydration draw the same
 * pair and a screenshot is reproducible. Pure: the catalogue sizes come from `character.ts`.
 */
export function companionsOf(own: CanaquizCharacter): [CanaquizCharacter, CanaquizCharacter] {
  return [shifted(own, 1), shifted(own, 2)];
}
