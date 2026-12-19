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
import {
  MAX_NOTE,
  emptyLayer,
  entryKey,
  liveOf,
  orphanKeys,
  sessionIdOf,
  sessionIdsOfRead,
  valueOf,
  type ColourValue,
  type Layer,
  type SlotValue,
} from './personalLayer';
import {
  editPersonalLayer,
  flushPersonalLayer,
  loadPersisted,
  personalDeviceKey,
  onPersonalLayerChanged,
  type LocalEdit,
} from './personalLayerSync';
import type { CalEvent } from './timetableLogic';

let layer = $state<Layer>(emptyLayer());
let ownerId: string | null = null;
let listening = false;

/** The layer of the signed-in account on this device. Reactive. */
export function personalLayer(): Layer {
  return ownerId !== null && ownerId === currentUserId() ? layer : emptyLayer();
}

async function reload(userId: string): Promise<void> {
  const deviceKey = personalDeviceKey();
  if (!deviceKey) return;
  const held = await loadPersisted(userId, deviceKey);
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
  if (!userId) return;
  if (!listening) {
    listening = true;
    onPersonalLayerChanged((changedFor) => {
      if (changedFor === ownerId) void reload(changedFor);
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
  return valueOf<ColourValue>(personalLayer(), entryKey('c', subjectKey))?.c ?? null;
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
  return s ? edit(entryKey('h', s.id), { at: s.at }) : NOT_KEPT;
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
  return edit(entryKey('n', s.id), t === '' ? null : { at: s.at, t: t.slice(0, MAX_NOTE) });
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
export function setSubjectColour(subjectKey: string, token: string | null): Promise<LocalEdit> {
  return edit(entryKey('c', subjectKey), token === null ? null : { c: token });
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
export function purgeOrphans(read: TimetableRead, knownLinkIds: ReadonlySet<string>): void {
  const keys = orphanKeys(
    personalLayer(),
    read.links,
    { from: read.from, to: read.to },
    sessionIdsOfRead(read.links),
    knownLinkIds
  );
  if (keys.length === 0) return;
  Log.d('timetable', `personal layer: ${keys.length} entries of vanished sessions purged`);
  for (const key of keys) void edit(key, null);
}

/** For tests. */
export function resetPersonalLayerStoreForTests(): void {
  layer = emptyLayer();
  ownerId = null;
}
