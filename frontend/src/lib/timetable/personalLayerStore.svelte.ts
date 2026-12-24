/**
 * THE PERSONAL LAYER AS THE SCREENS READ IT (owner, 2026-12-19): reactive, over the sealed copy and the
 * "Mes notes" sync of `personalLayerSync.ts`, and the gestures the Calendrier offers on it - hide or show
 * one session, a note, an own slot, a subject colour - plus the silent purge of what the school removed.
 *
 * Every gesture is a local edit first ({@link editPersonalLayer}: sealed, then told to the other
 * devices) and answers what it came to, so a screen can say "full" or "not kept" in the member's words.
 */
import { currentUserId } from '$lib/stores/userState.svelte';
import { Log } from '$lib/utils/Log';
import type { TimetableRead } from './api';
import { OCC_VERSION } from './icsParser';
import { SUBJECT_PALETTE_SIZE } from './subjectColor';
import {
  MAX_NOTE,
  emptyLayer,
  entryKey,
  liveOf,
  sessionIdOf,
  valueOf,
  type ColourValue,
  type HideValue,
  type Layer,
  type SlotValue,
} from './personalLayer';
import {
  editPersonalLayer,
  flushPersonalLayer,
  forgetLinkEntries,
  linkEntryKeys,
  readPersistedLocked,
  personalDeviceKey,
  purgeOrphanedEntries,
  onPersonalLayerChanged,
  type LocalEdit,
} from './personalLayerSync';
import type { CalEvent } from './timetableLogic';

let layer = $state<Layer>(emptyLayer());
let ownerId: string | null = null;
/**
 * The account a screen asked the layer for. A screen opened on a cold start asks BEFORE the device key
 * exists (the sealed copy cannot be read yet), so `ownerId` is still null when the carrier arrives with
 * its key: the reload that arrival tells must follow who was asked for, not who was last loaded.
 */
let wantedFor: string | null = null;
let listening = false;

/** The layer of the signed-in account on this device. Reactive. */
export function personalLayer(): Layer {
  return ownerId !== null && ownerId === currentUserId() ? layer : emptyLayer();
}

async function reload(userId: string): Promise<void> {
  const deviceKey = personalDeviceKey();
  if (!deviceKey) {
    Log.d(
      'timetable',
      'personal layer: no device key yet, the screen loads it when the carrier arrives'
    );
    return;
  }
  const held = await readPersistedLocked(userId, deviceKey);
  if (currentUserId() !== userId) return;
  ownerId = userId;
  layer = held.layer;
}

/**
 * Opens the layer for the signed-in account: reads the sealed copy, follows what other devices send,
 * and announces this device's snapshot once per self thread. Called at every opening of the section.
 */
export async function attachPersonalLayer(): Promise<void> {
  const userId = currentUserId();
  if (!userId) {
    Log.d('timetable', 'personal layer: no signed-in account yet, nothing to attach');
    return;
  }
  wantedFor = userId;
  if (!listening) {
    listening = true;
    onPersonalLayerChanged((changedFor) => {
      if (changedFor === ownerId || changedFor === wantedFor) void reload(changedFor);
    });
  }
  await reload(userId);
  await flushPersonalLayer({ announce: true });
}

/** The note of a session, or `null`. */
export function noteOf(sessionId: string): string | null {
  return valueOf<{ at: string; t: string }>(personalLayer(), entryKey('n', sessionId))?.t ?? null;
}

/** Whether a session is hidden. */
export function isHidden(sessionId: string): boolean {
  return valueOf(personalLayer(), entryKey('h', sessionId)) !== null;
}

/** The colour token the member chose for a subject, or `null` (the automatic one applies). */
export function subjectColourOf(subjectKey: string): string | null {
  const token = valueOf<ColourValue>(personalLayer(), entryKey('c', subjectKey))?.c ?? null;
  return token === 'auto' ? null : token;
}

/** The palette token of a slot (`subject-3` for 3): what the layer stores. */
const slotToken = (slot: number): string => `subject-${slot}`;

/**
 * The member's colour choices as `subjectColor`'s `overrides` (subject key -> palette slot). A token this
 * build does not know (a newer palette) is left out: the automatic colour applies, never a guess.
 */
export function colourOverrides(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { id, value } of liveOf<ColourValue>(personalLayer(), 'c')) {
    const m = /^subject-(\d{1,2})$/.exec(value.c);
    const slot = m ? Number(m[1]) : 0;
    if (slot >= 1 && slot <= SUBJECT_PALETTE_SIZE) out[id] = slot;
  }
  return out;
}

/** The note on a lesson, or `null` (also for a lesson with no stable identity). */
export function noteOfEvent(event: CalEvent): string | null {
  const id = sessionIdOf(event.linkId, event.uid, event.occ);
  return id === null ? null : noteOf(id);
}

/** Whether the layer can carry a change on this lesson (a school lesson with a stable identity). */
export function isAnnotatable(event: CalEvent): boolean {
  return event.linkId !== 'own' && sessionIdOf(event.linkId, event.uid, event.occ) !== null;
}

/** The id of an own slot's event, or `null` for a school lesson. */
export function ownSlotIdOf(event: CalEvent): string | null {
  return event.linkId === 'own' && event.key.startsWith('own:') ? event.key.slice(4) : null;
}

/** A hidden session as the "Cours masques" list draws it: newest first. */
export interface HiddenSession {
  id: string;
  /** The session's start. */
  at: string;
  /** Its title, or `null` when the hide came from a build that did not keep it. */
  title: string | null;
}

/** Every hidden session, whether or not the loaded period contains it. */
export function hiddenSessions(): HiddenSession[] {
  return liveOf<HideValue>(personalLayer(), 'h')
    .map(({ id, value }) => ({ id, at: value.at, title: value.t ?? null }))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1));
}

function sessionOf(event: CalEvent): { id: string; at: string } | null {
  const id = sessionIdOf(event.linkId, event.uid, event.occ);
  if (id === null) {
    Log.w('timetable', 'this lesson cannot carry a personal change (no stable identity)');
    return null;
  }
  return { id, at: event.start.toISOString() };
}

/** An edit, with the screens' layer moved to its result as soon as it is kept (not on the next reload). */
async function edit(
  key: string,
  value: Parameters<typeof editPersonalLayer>[1]
): Promise<LocalEdit> {
  const out = await editPersonalLayer(key, value);
  if (out.ok) {
    ownerId = currentUserId();
    layer = out.layer;
  }
  return out;
}

const NOT_KEPT: LocalEdit = { ok: false, reason: 'invalid' };

/** Hides ONE session (not its subject). */
export async function hideSession(event: CalEvent): Promise<LocalEdit> {
  const s = sessionOf(event);
  return s ? edit(entryKey('h', s.id), { at: s.at, t: event.title, o: OCC_VERSION }) : NOT_KEPT;
}

/** Shows a hidden session again, from the "Cours masques" list. */
export function showSession(sessionId: string): Promise<LocalEdit> {
  return edit(entryKey('h', sessionId), null);
}

/** Sets, or with an empty text removes, the note of a session. */
export async function setNote(event: CalEvent, text: string): Promise<LocalEdit> {
  const s = sessionOf(event);
  if (!s) return NOT_KEPT;
  const t = text.trim();
  return edit(
    entryKey('n', s.id),
    t === '' ? null : { at: s.at, t: t.slice(0, MAX_NOTE), o: OCC_VERSION }
  );
}

/** Adds an own slot: private to the member, never sent to a school link. */
export function addOwnSlot(slot: SlotValue): Promise<LocalEdit> {
  return edit(entryKey('s', crypto.randomUUID()), slot);
}

/** Removes an own slot. */
export function removeOwnSlot(id: string): Promise<LocalEdit> {
  return edit(entryKey('s', id), null);
}

/** Changes a subject's colour, or with `null` goes back to the automatic one. */
export function setSubjectColour(subjectKey: string, slot: number | null): Promise<LocalEdit> {
  return edit(entryKey('c', subjectKey), slot === null ? null : { c: slotToken(slot) });
}

/** The own slots, for the list that removes them. */
export function ownSlots(): { id: string; value: SlotValue }[] {
  return liveOf<SlotValue>(personalLayer(), 's').map(({ id, value }) => ({ id, value }));
}

/**
 * Deletes, silently, the hides and notes whose session the school removed ("Effacee sans rien dire",
 * owner, 2026-12-19). Called after a SUCCESSFUL read of the account's links, with the account's own link
 * ids as the server just answered them: a failed read never reaches here, and `orphanKeys` itself skips
 * a link whose read was not `ok` or was truncated. Each purge is an ordinary edit, so it reaches the
 * other devices as a deletion.
 */
export async function purgeOrphans(
  read: TimetableRead,
  knownLinkIds: ReadonlySet<string>
): Promise<number> {
  // The job reads the layer as it is NOW (merged with what peers sent), never this screen's older copy.
  const purged = await purgeOrphanedEntries(read, knownLinkIds);
  if (purged > 0) {
    const userId = currentUserId();
    if (userId) await reload(userId);
  }
  return purged;
}

/**
 * The notes and hides on `linkId` that removing it would take with it, read from the SEALED copy (never
 * from this store's own, which is empty until the Calendrier is on and loaded). `null` when the sealed
 * copy cannot be read now. The caller says so in its confirmation, then passes the same list to
 * {@link forgetPersonalLinkEntries}: what was announced is what goes.
 */
export function announceLinkEntries(linkId: string): Promise<string[] | null> {
  return linkEntryKeys(linkId);
}

/** The member removed `linkId`: the entries announced for it are deleted with it (see `forgetLinkEntries`). */
export async function forgetPersonalLinkEntries(
  linkId: string,
  announced: readonly string[] | null
): Promise<void> {
  const res = await forgetLinkEntries(linkId, announced);
  if (!res.ok) throw new LinkRemovalRefused(res.reason);
  const userId = currentUserId();
  if (res.n > 0 && userId) await reload(userId);
}

/** The link's floor could not be written, so the link must stay (the member is told why). */
export class LinkRemovalRefused extends Error {
  constructor(readonly reason: 'locked' | 'unreadable' | 'floors_full' | 'not_kept') {
    super(`the removal of the link was refused: ${reason}`);
    this.name = 'LinkRemovalRefused';
  }
}

/** For tests. */
export function resetPersonalLayerStoreForTests(): void {
  layer = emptyLayer();
  ownerId = null;
  wantedFor = null;
  listening = false;
}
