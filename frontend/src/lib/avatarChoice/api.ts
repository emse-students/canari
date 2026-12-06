import { apiFetch } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import type { FaceBox, Square } from './crop';

/** One photo the member may choose: its MiGallery id and their face in it. */
export interface AvatarCandidate {
  assetId: string;
  face: FaceBox;
}

/** Where the member stands (`GET /api/users/me/avatar-choice`). */
export type AvatarChoice =
  | { mode: 'auto' }
  | { mode: 'none' }
  | { mode: 'photo'; assetId: string; crop: Square; lapsed: boolean };

const BASE = '/api/users/me';

/** The member's current choice. Throws a typed `ApiRefusalError` on a refusal. */
export async function loadAvatarChoice(): Promise<AvatarChoice> {
  Log.d('AvatarChoice', 'reading the member choice');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`);
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice read failed');
  return (await res.json()) as AvatarChoice;
}

/**
 * The member's own matched MiGallery photos. A gallery that cannot answer is a refusal (503), never an
 * empty list: "you have no photo" would be a statement nobody checked.
 */
export async function loadAvatarCandidates(): Promise<AvatarCandidate[]> {
  Log.d('AvatarChoice', 'reading the candidates');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-candidates`);
  if (!res.ok) throw await refusalFromResponse(res, 'avatar candidates read failed');
  const body = (await res.json()) as { photos?: { asset_id: string; face: FaceBox }[] };
  return (body.photos ?? []).map((p) => ({ assetId: p.asset_id, face: p.face }));
}

/**
 * One candidate's picture as a blob URL (the request carries the session's bearer, which an `<img>`
 * cannot). The caller owns the URL and revokes it.
 */
export async function loadCandidateImage(
  assetId: string,
  size: 'thumbnail' | 'preview'
): Promise<string> {
  const res = await apiFetch(
    `${coreUrl()}${BASE}/avatar-candidates/${encodeURIComponent(assetId)}/image?size=${size}`
  );
  if (!res.ok) throw await refusalFromResponse(res, 'avatar candidate image failed');
  return URL.createObjectURL(await res.blob());
}

/** Saves the member's choice: a square of a photo, or "none". A refusal is typed and carries its code. */
export async function saveAvatarChoice(
  choice: { mode: 'none' } | { mode: 'photo'; assetId: string; crop: Square }
): Promise<AvatarChoice> {
  Log.d('AvatarChoice', `saving the choice: ${choice.mode}`);
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(choice),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice save failed');
  return (await res.json()) as AvatarChoice;
}

/** Back to the automatic photo. */
export async function resetAvatarChoice(): Promise<AvatarChoice> {
  Log.d('AvatarChoice', 'back to the automatic photo');
  const res = await apiFetch(`${coreUrl()}${BASE}/avatar-choice`, { method: 'DELETE' });
  if (!res.ok) throw await refusalFromResponse(res, 'avatar choice reset failed');
  return (await res.json()) as AvatarChoice;
}
