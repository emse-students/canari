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
  /** The last push of the grid into MiConnect, or null when none was ever recorded. */
  miconnect: { at: string; ok: boolean; reason: string | null } | null;
}

/** What removing a couple touches (counted before, and answered after). */
export interface CoupleImpact {
  rules: number;
  rulesKept: number;
  grants: number;
  governor: string | null;
  users: number;
  posterMaps: number;
  subscriptions: number;
  monthLinks: number;
  pins: number;
  reachCleaned: number;
  /** What REFUSES the removal: content that would be left with no space at all. */
  monthProjectsLost: number;
  pinsLost: number;
  reachLost: number;
}

/** How many of each kind of content refuses a removal; zero when none does. */
export function blockerCount(impact: CoupleImpact): number {
  return impact.posterMaps + impact.monthProjectsLost + impact.pinsLost + impact.reachLost;
}

/** The refusal codes the grid routes answer with: classified at the throw, never read from a message. */
const GRID_ERROR_CODES = [
  'GRID_SLUG_INVALID',
  'GRID_LABEL_INVALID',
  'GRID_UNKNOWN_CAMPUS',
  'GRID_UNKNOWN_FORMATION',
  'GRID_UNKNOWN_COUPLE',
  'GRID_COUPLE_EXISTS',
  'GRID_COUPLE_NOT_ATTACHED',
  'GRID_COUPLE_HAS_CONTENT',
  'GRID_FORMATION_IN_FORMS',
  'GRID_LIMIT_REACHED',
  'GRID_PUSH_FAILED',
  'GRID_STILL_ATTACHED',
] as const;
export type GridErrorCode = (typeof GRID_ERROR_CODES)[number];

/** A refused grid call: the status and the typed code when the server sent one. */
export class GridApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: GridErrorCode | null,
    /** The typed detail of the refusal: the blockers of a removal, the reason of a failed push, the forms count. */
    readonly detail: Record<string, unknown> = {}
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
    case 'GRID_COUPLE_HAS_CONTENT': {
      const b = (err instanceof GridApiError ? err.detail.blockers : null) as Record<
        string,
        number
      > | null;
      return m.admin_grid_error_has_content({
        posterMaps: b?.posterMaps ?? 0,
        monthProjects: b?.monthProjects ?? 0,
        pins: b?.pins ?? 0,
        reach: b?.reach ?? 0,
      });
    }
    case 'GRID_FORMATION_IN_FORMS':
      return m.admin_grid_error_formation_in_forms({
        forms: Number(err instanceof GridApiError ? err.detail.forms : 0) || 0,
      });
    case 'GRID_PUSH_FAILED':
      return m.admin_grid_error_push_failed({
        reason: pushReasonLabel(err instanceof GridApiError ? err.detail.reason : null),
      });
    case 'GRID_LIMIT_REACHED':
      return m.admin_grid_error_limit();
    case 'GRID_STILL_ATTACHED':
      return m.admin_grid_error_still_attached();
    case 'GRID_COUPLE_EXISTS':
      return m.admin_grid_error_exists();
    default:
      return m.admin_grid_error_generic();
  }
}

/** The words of a push failure's `reason` (a typed value, never read from a message). */
export function pushReasonLabel(reason: unknown): string {
  switch (reason) {
    case 'not_configured':
      return m.admin_grid_push_reason_not_configured();
    case 'refused':
      return m.admin_grid_push_reason_refused();
    case 'invalid':
      return m.admin_grid_push_reason_invalid();
    case 'unreachable':
      return m.admin_grid_push_reason_unreachable();
    default:
      return m.admin_grid_push_reason_upstream();
  }
}

const BASE = () => `${socialUrl()}/api/associations/spaces/grid`;

async function failed(res: Response, what: string): Promise<GridApiError> {
  const body = await readJsonBody<Record<string, unknown>>(res, 'campusGridAdmin');
  const code = GRID_ERROR_CODES.find((c) => c === body?.code) ?? null;
  Log.w('campusGridAdmin', `${what} refused: ${res.status} ${code ?? ''}`);
  return new GridApiError(res.status, code, body ?? {});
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
  method: 'PUT' | 'DELETE' | 'POST',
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

/** Pushes the grid into MiConnect again (after a failed push); a failure is the typed 502 of the writes. */
export async function publishGrid(): Promise<void> {
  await send('POST', 'publish', 'publish the grid');
}
