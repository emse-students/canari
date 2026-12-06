import { apiFetch } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';

/**
 * Where the member stands on "no photo": `none` when they chose to show none, `auto` otherwise (the
 * photo MiGallery serves, chosen there or picked by it). Photos are chosen at MiGallery, never here.
 */
export type AvatarChoice = { mode: 'auto' | 'none' };

const BASE = '/api/users/me';

/** The member's current choice. Throws a typed `ApiRefusalError` on a refusal. */
export async function loadAvatarChoice(): Promise<AvatarChoice> {
  Log.d('AvatarChoice', 'reading the member choice');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`);
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice read failed');
  return (await res.json()) as AvatarChoice;
}

/** "Aucune photo": initials, and the gallery is no longer asked for this member. */
export async function chooseNoPhoto(): Promise<AvatarChoice> {
  Log.d('AvatarChoice', 'choosing no photo');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`, { method: 'PUT' });
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice save failed');
  return (await res.json()) as AvatarChoice;
}

/** Back to the photo MiGallery serves. */
export async function resetAvatarChoice(): Promise<AvatarChoice> {
  Log.d('AvatarChoice', 'back to the gallery photo');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`, { method: 'DELETE' });
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice reset failed');
  return (await res.json()) as AvatarChoice;
}

/** The member is back from MiGallery's picker: the server drops its cached copy of their photo. */
export async function refreshOwnAvatarOnServer(): Promise<void> {
  Log.d('AvatarChoice', 'asking the server to drop the cached photo');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-refresh`, { method: 'POST' });
  if (!res.ok) throw await refusalFromResponse(res, 'avatar refresh failed');
}
