import { stepCharacter, type CanaquizCharacter } from './character';

/**
 * TWO CHARACTERS THAT KEEP A PLAYER'S OWN COMPANY on a wide screen (the code screen, the lobby):
 * the player's character with another skin, hair colour and outfit, so they read as friends and never as
 * clones. Derived by stepping the catalogue, never random, so a server render and a hydration draw the
 * same pair and a screenshot is reproducible. Pure: the catalogue sizes come from `character.ts`.
 */
export function companionsOf(own: CanaquizCharacter): [CanaquizCharacter, CanaquizCharacter] {
  const first = stepCharacter(
    stepCharacter(stepCharacter(own, 'skin', 1), 'hairColor', 1),
    'outfitColor',
    1
  );
  const second = stepCharacter(
    stepCharacter(stepCharacter(own, 'skin', -1), 'hairColor', -1),
    'outfitColor',
    -1
  );
  return [first, second];
}
