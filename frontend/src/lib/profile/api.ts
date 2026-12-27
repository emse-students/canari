import { apiFetch } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { socialUrl } from '$lib/utils/apiUrl';
import { coreUrl } from '$lib/utils/apiUrl';
import type { Campus, CursusEntry, Post } from './miconnectProfile';

/** Current membership row on a user profile. */
export interface UserMembershipRow {
  associationId: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  role: string;
  /** The row's kind - lets the client hide finished campaign lists and count by kind. */
  type?: 'association' | 'list' | 'institution';
  /** Lists only: campaign year; null for associations. */
  promo?: number | null;
}

/** Past/honorary association role on a user profile. */
export interface UserRoleHistoryRow {
  id: string;
  userId: string;
  associationId: string;
  associationName: string;
  associationSlug: string;
  associationLogoUrl: string | null;
  roleTitle: string;
  startYear: number | null;
  endYear: number | null;
  sortOrder: number;
  createdAt: string;
}

/** Directory search result row. */
export interface DirectoryUserRow {
  id: string;
  displayName: string | null;
  promo: number | null;
  formation: string | null;
  campus: Campus | null;
  cursus: CursusEntry[];
  posts: Post[];
  bio: string | null;
}

export interface DirectorySearchResult {
  users: DirectoryUserRow[];
  total: number;
}

/** Loads public association memberships for a user. */
export async function fetchUserMemberships(userId: string): Promise<UserMembershipRow[]> {
  const res = await apiFetch(
    `${socialUrl()}/api/associations/users/${encodeURIComponent(userId)}/memberships`
  );
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as UserMembershipRow[];
}

/** Loads role history for a user profile. */
export async function fetchUserRoleHistory(userId: string): Promise<UserRoleHistoryRow[]> {
  const res = await apiFetch(
    `${socialUrl()}/api/associations/users/${encodeURIComponent(userId)}/role-history`
  );
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return (await res.json()) as UserRoleHistoryRow[];
}

/** A parrainage relative from the Sky app, keyed by Authentik sub. */
export interface SkyEntourageMember {
  prenom: string;
  nom: string;
  level: number | null;
  kind: string; // 'parrainage' (officiel) | 'adoption'
  sub: string | null;
}

/** Parrainage entourage (sponsors / godchildren) of a user, from Sky. */
export interface SkyEntourage {
  found: boolean;
  parrains: SkyEntourageMember[];
  fillots: SkyEntourageMember[];
}

/**
 * Reads a Sky entourage answer into the shape the profile renders, or throws.
 *
 * The core-service proxy relays Sky's body UNTOUCHED, so its shape is Sky's to change. A body that
 * is not an object is not an entourage and is REFUSED (and logged by the caller); a missing list is
 * an empty one, which is what `{ found: false }` means. Without this the page template read
 * `parrains.length` on `undefined` and the whole profile route crashed.
 */
export function parseSkyEntourage(body: unknown): SkyEntourage {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('parrainage: the answer is not an entourage object');
  }
  const o = body as Partial<Record<keyof SkyEntourage, unknown>>;
  const list = (v: unknown): SkyEntourageMember[] => (Array.isArray(v) ? v : []);
  return { found: o.found === true, parrains: list(o.parrains), fillots: list(o.fillots) };
}

/**
 * Loads a user's parrainage entourage from the Sky app (via the core-service
 * proxy). Read-only; returns an empty tree if Sky is unreachable or unlinked.
 */
export async function fetchUserParrainage(userId: string): Promise<SkyEntourage> {
  const res = await apiFetch(`${coreUrl()}/api/users/${encodeURIComponent(userId)}/parrainage`);
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return parseSkyEntourage(await res.json());
}

/** Adds a role history entry to the caller's profile. */
export async function createMyRoleHistory(payload: {
  associationId: string;
  roleTitle: string;
  startYear?: number;
  endYear?: number;
}): Promise<UserRoleHistoryRow> {
  const res = await apiFetch(`${socialUrl()}/api/associations/users/me/role-history`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.message || `Erreur (${res.status})`);
  }
  return (await res.json()) as UserRoleHistoryRow;
}

/** Updates a role history entry on the caller's profile. */
export async function updateMyRoleHistory(
  entryId: string,
  payload: Partial<{
    associationId: string;
    roleTitle: string;
    startYear: number | null;
    endYear: number | null;
  }>
): Promise<UserRoleHistoryRow> {
  const res = await apiFetch(
    `${socialUrl()}/api/associations/users/me/role-history/${encodeURIComponent(entryId)}`,
    { method: 'PATCH', body: JSON.stringify(payload) }
  );
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.message || `Erreur (${res.status})`);
  }
  return (await res.json()) as UserRoleHistoryRow;
}

/** Deletes a role history entry from the caller's profile. */
export async function deleteMyRoleHistory(entryId: string): Promise<void> {
  const res = await apiFetch(
    `${socialUrl()}/api/associations/users/me/role-history/${encodeURIComponent(entryId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw await refusalFromResponse(res, 'role history delete refused');
}

/** Formats a role history period for display. */
export function formatRoleHistoryPeriod(startYear: number | null, endYear: number | null): string {
  if (startYear != null && endYear != null) return `${startYear} - ${endYear}`;
  if (startYear != null) return `Depuis ${startYear}`;
  if (endYear != null) return `Jusqu'en ${endYear}`;
  return '';
}

/** Searches the user directory with optional filters. */
export async function searchDirectory(params: {
  q?: string;
  promo?: number;
  formation?: string;
  campus?: Campus;
  post?: Post;
  associationId?: string;
  /** `name` asks for A-Z order even with a name query (default: closest match first). */
  sort?: 'name';
  limit?: number;
  offset?: number;
}): Promise<DirectorySearchResult> {
  const p = new URLSearchParams();
  if (params.q?.trim()) p.set('q', params.q.trim());
  if (params.promo != null && !Number.isNaN(params.promo)) p.set('promo', String(params.promo));
  if (params.formation?.trim()) p.set('formation', params.formation.trim());
  if (params.campus) p.set('campus', params.campus);
  if (params.post) p.set('post', params.post);
  if (params.associationId?.trim()) p.set('associationId', params.associationId.trim());
  if (params.sort) p.set('sort', params.sort);
  if (params.limit != null) p.set('limit', String(params.limit));
  if (params.offset != null) p.set('offset', String(params.offset));

  const res = await apiFetch(`${coreUrl()}/api/users/directory?${p.toString()}`);
  if (!res.ok) throw await refusalFromResponse(res, 'directory search refused');
  return (await res.json()) as DirectorySearchResult;
}
