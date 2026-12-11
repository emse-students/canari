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

/**
 * The characters of other members, for the game screens, by account id: only the ones that chose one
 * and whose profile the caller may read are present. Ids go in the query like `GET /users/batch`.
 */
export async function loadCharacters(
  ids: readonly string[]
): Promise<Map<string, CanaquizCharacter>> {
  const out = new Map<string, CanaquizCharacter>();
  if (ids.length === 0) return out;
  Log.d('CANAQUIZ', `reading ${ids.length} character(s)`);
  const res = await apiFetch(
    `${coreUrl()}/api/users/canaquiz-characters?ids=${encodeURIComponent(ids.join(','))}`
  );
  if (!res.ok) throw await refusalFromResponse(res, 'characters read failed');
  const body = (await res.json()) as { characters: Record<string, unknown> };
  for (const [id, spec] of Object.entries(body.characters)) {
    const checked = validateCharacter(spec);
    if (checked.ok) out.set(id, checked.character);
    else
      Log.w(
        'CANAQUIZ',
        `character of ${id.slice(0, 8)} not drawable here: ${checked.refusal.reason}`
      );
  }
  return out;
}
