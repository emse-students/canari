import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { readJsonBody } from '$lib/utils/readJsonBody';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import type { CampusGrid } from '$lib/grid/campusGrid.svelte';

/**
 * THE PLATFORM ADMIN'S CAMPUS AND FORMATION GRID (WP-D1b, owner 2026-12-24): the calls behind the
 * `Campus et formations` section. Platform admin only; the server is the authority and journals every
 * write. Pure transport - the screen is `CampusesSection.svelte`.
 */

/** One journal line, as `GET .../spaces/grid` serves it. */
export interface GridJournalLine {
  id: string;
  at: string;
  actor: string | null;
  source: string;
  action: string;
  formation: string | null;
  campus: string | null;
  detail: Record<string, unknown>;
}

/** The screen's one read: the grid, the profiles outside it, the journal. */
export interface GridOverview {
  grid: CampusGrid;
  /** Accounts with a cursus entry whose couple is not attached (they open no space for it). */
  outsideGrid: number;
  /** Students none of whose entries is an attached couple: no space at all. */
  withoutSpace: number;
  journal: GridJournalLine[];
}

/** What removing a couple touches (counted before, and answered after). */
export interface CoupleImpact {
  rules: number;
  rulesKept: number;
  grants: number;
  governor: string | null;
  users: number;
  posterMaps: number;
}

/** The refusal codes the grid routes answer with: classified at the throw, never read from a message. */
export const GRID_ERROR_CODES = [
  'GRID_SLUG_INVALID',
  'GRID_LABEL_INVALID',
  'GRID_UNKNOWN_CAMPUS',
  'GRID_UNKNOWN_FORMATION',
  'GRID_UNKNOWN_COUPLE',
  'GRID_COUPLE_EXISTS',
  'GRID_COUPLE_NOT_ATTACHED',
  'GRID_COUPLE_HAS_POSTER_MAP',
  'GRID_STILL_ATTACHED',
] as const;
export type GridErrorCode = (typeof GRID_ERROR_CODES)[number];

/** A refused grid call: the status and the typed code when the server sent one. */
export class GridApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: GridErrorCode | null
  ) {
    super(`grid call refused (${status}${code ? ` ${code}` : ''})`);
    this.name = 'GridApiError';
  }
}

/** The sentence an admin reads for a refusal; an unknown code or none is the generic failure. */
export function gridErrorMessage(err: unknown): string {
  const code = err instanceof GridApiError ? err.code : null;
  switch (code) {
    case 'GRID_SLUG_INVALID':
      return m.admin_grid_error_slug();
    case 'GRID_LABEL_INVALID':
      return m.admin_grid_error_label();
    case 'GRID_COUPLE_HAS_POSTER_MAP':
      return m.admin_grid_error_poster_map();
    case 'GRID_STILL_ATTACHED':
      return m.admin_grid_error_still_attached();
    case 'GRID_COUPLE_EXISTS':
      return m.admin_grid_error_exists();
    default:
      return m.admin_grid_error_generic();
  }
}

const BASE = () => `${socialUrl()}/api/associations/spaces/grid`;

async function failed(res: Response, what: string): Promise<GridApiError> {
  const body = await readJsonBody<{ code?: unknown }>(res, 'campusGridAdmin');
  const code = GRID_ERROR_CODES.find((c) => c === body?.code) ?? null;
  Log.w('campusGridAdmin', `${what} refused: ${res.status} ${code ?? ''}`);
  return new GridApiError(res.status, code);
}

const seg = encodeURIComponent;

/** The grid, the outside-grid counters and the journal. */
export async function fetchGridOverview(): Promise<GridOverview> {
  Log.d('campusGridAdmin', 'overview');
  const res = await apiFetch(BASE());
  if (!res.ok) throw await failed(res, 'overview');
  return (await res.json()) as GridOverview;
}

async function send(
  method: 'PUT' | 'DELETE',
  path: string,
  what: string,
  body?: unknown
): Promise<Response> {
  Log.d('campusGridAdmin', what);
  const res = await apiFetch(`${BASE()}/${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw await failed(res, what);
  return res;
}

/** Creates a campus or renames it (the slug never changes). */
export async function saveCampus(slug: string, label: string): Promise<void> {
  await send('PUT', `campuses/${seg(slug)}`, `save campus ${slug}`, { label });
}

/** Deletes a campus; refused while a formation is still attached to it. */
export async function deleteCampus(slug: string): Promise<void> {
  await send('DELETE', `campuses/${seg(slug)}`, `delete campus ${slug}`);
}

/** Creates a formation or renames it (the slug never changes). */
export async function saveFormation(slug: string, label: string): Promise<void> {
  await send('PUT', `formations/${seg(slug)}`, `save formation ${slug}`, { label });
}

/** Deletes a formation; refused while it is still attached to a campus. */
export async function deleteFormation(slug: string): Promise<void> {
  await send('DELETE', `formations/${seg(slug)}`, `delete formation ${slug}`);
}

/** Attaches a formation to a campus: the couple (and its space) now exists. */
export async function attachCouple(formation: string, campus: string): Promise<void> {
  await send('PUT', `couples/${seg(formation)}/${seg(campus)}`, `attach ${formation}@${campus}`);
}

/** What detaching would delete, for the confirmation sentence. */
export async function fetchCoupleImpact(formation: string, campus: string): Promise<CoupleImpact> {
  Log.d('campusGridAdmin', `impact ${formation}@${campus}`);
  const res = await apiFetch(`${BASE()}/couples/${seg(formation)}/${seg(campus)}/impact`);
  if (!res.ok) throw await failed(res, 'impact');
  return (await res.json()) as CoupleImpact;
}

/** Detaches the couple ("Autoriser et nettoyer"): what named exactly it is cleaned, and answered. */
export async function detachCouple(formation: string, campus: string): Promise<CoupleImpact> {
  const res = await send(
    'DELETE',
    `couples/${seg(formation)}/${seg(campus)}`,
    `detach ${formation}@${campus}`
  );
  return (await res.json()) as CoupleImpact;
}
