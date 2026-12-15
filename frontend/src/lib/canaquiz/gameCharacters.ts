import { Log } from '$lib/utils/Log';
import { randomCharacter, validateCharacter, type CanaquizCharacter } from './character';
import { seedFrom, seededRng } from './gameView';

/**
 * The character a player is drawn with: the account's own when the server sent a valid spec, and
 * otherwise one drawn FROM the player id, so a guest (who has no stored character) looks the same on
 * the projector and on every phone.
 */
export function characterFor(
  characters: Record<string, unknown> | undefined,
  playerId: string
): CanaquizCharacter {
  const spec = characters?.[playerId];
  if (spec !== undefined) {
    const checked = validateCharacter(spec);
    if (checked.ok) return checked.character;
    Log.w(
      'CANAQUIZ',
      `character of a player not drawable (${checked.refusal.reason}), drawn from id`
    );
  }
  return randomCharacter(seededRng(seedFrom(playerId)));
}
