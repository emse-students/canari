import { SvelteMap } from 'svelte/reactivity';
import type { MediaRef } from '$lib/media';
import type { Conversation } from '$lib/types';
import { Log } from '$lib/utils/Log';
import type { GroupImageRef } from './groupImage';

/**
 * THE KEY MATERIAL OF EVERY ENCRYPTED GROUP PICTURE THIS SESSION HOLDS, by media id - so an avatar,
 * drawn in a dozen places from nothing but an `imageMediaId`, can open it without each place being
 * handed the key (owner, 2026-12-30: group pictures are encrypted like conversation attachments).
 *
 * It mirrors the conversation rows' `imageRef` (the durable copy, persisted with the row) and is
 * filled from them ({@link syncGroupImageRefs}) and by the frame handler the instant a frame is read.
 * Memory only, reactive, and emptied at sign-out ({@link forgetGroupImageRefs}): a key never outlives
 * the session that holds the account.
 */
const refs = new SvelteMap<string, GroupImageRef>();

/** Remembers the key material of the picture `mediaId`. */
export function rememberGroupImageRef(mediaId: string, ref: GroupImageRef): void {
  Log.d('GroupImageRefs', 'remembered a group picture key');
  refs.set(mediaId, ref);
}

/** The key material of `mediaId`, or undefined for a public picture or one not yet read. Reactive. */
export function groupImageRefOf(mediaId: string): GroupImageRef | undefined {
  return refs.get(mediaId);
}

/**
 * Makes the registry say what the conversation rows say: every row's key material is held and a key
 * no row holds any more is dropped (a left group, a replaced picture, a sign-out that emptied the
 * map), so the registry never outlives the rows it mirrors.
 */
export function syncGroupImageRefs(
  rows: Iterable<Pick<Conversation, 'imageMediaId' | 'imageRef'>>
) {
  const wanted: Record<string, GroupImageRef> = Object.create(null);
  for (const row of rows) {
    if (row.imageMediaId && row.imageRef) wanted[row.imageMediaId] = row.imageRef;
  }
  for (const id of refs.keys()) {
    if (!(id in wanted)) refs.delete(id);
  }
  for (const [id, ref] of Object.entries(wanted)) {
    const held = refs.get(id);
    if (!held || held.key !== ref.key) refs.set(id, ref);
  }
}

/** Empties the registry (sign-out, account erasure). */
export function forgetGroupImageRefs(): void {
  Log.d('GroupImageRefs', `forgot ${refs.size} group picture key(s)`);
  refs.clear();
}

/** The attachment reference that opens `mediaId` through the shared decrypt path (`mediaBlobCache`). */
export function mediaRefOfGroupImage(mediaId: string, ref: GroupImageRef): MediaRef {
  return {
    type: 'image',
    mediaId,
    key: ref.key,
    iv: ref.iv,
    mimeType: ref.mimeType,
    size: ref.size,
    ...(ref.width !== undefined ? { width: ref.width } : {}),
    ...(ref.height !== undefined ? { height: ref.height } : {}),
  };
}
