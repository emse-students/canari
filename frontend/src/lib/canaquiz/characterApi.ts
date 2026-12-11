import { apiFetch } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { validateCharacter, type CanaquizCharacter } from './character';

/** Where the member's character lives: the account, so every device and a reinstall read the same one. */
const MINE = '/api/users/me/canaquiz-character';

/**
 * The member's own character, or `null` when they never chose one. A body the catalogue of THIS build
 * cannot draw (a newer client saved a bigger index) reads as `null` and is logged, never half-drawn.
 */
export async function loadMyCharacter(): Promise<CanaquizCharacter | null> {
  Log.d('CANAQUIZ', 'reading my character');
  const res = await apiFetch(`${coreUrl()}${MINE}`);
  if (!res.ok) throw await refusalFromResponse(res, 'character read failed');
  const body = (await res.json()) as { character: unknown };
  if (body.character === null) return null;
  const checked = validateCharacter(body.character);
  if (!checked.ok) {
    Log.w('CANAQUIZ', `stored character not drawable here: ${checked.refusal.reason}`);
    return null;
  }
  return checked.character;
}

/** Stores the member's character on the account; throws a typed refusal when the server refuses it. */
export async function saveMyCharacter(character: CanaquizCharacter): Promise<CanaquizCharacter> {
  Log.d('CANAQUIZ', 'saving my character');
  const res = await apiFetch(`${coreUrl()}${MINE}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(character),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'character save failed');
  return ((await res.json()) as { character: CanaquizCharacter }).character;
}
