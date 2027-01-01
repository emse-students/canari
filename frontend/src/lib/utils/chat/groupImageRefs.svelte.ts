import { SvelteMap } from 'svelte/reactivity';
import type { MediaRef } from '$lib/media';
import type { Conversation } from '$lib/types';
import { Log } from '$lib/utils/Log';
import type { GroupImageRef } from './groupImage';

/**
 * THE KEY MATERIAL OF EVERY ENCRYPTED GROUP PICTURE THIS SESSION HOLDS, by GROUP and media id - so an
 * avatar, drawn in a dozen places from nothing but a conversation id and an `imageMediaId`, can open
 * it without each place being handed the key (owner, 2026-12-30: group pictures are encrypted like
 * conversation attachments).
 *
 * KEYED BY THE GROUP TOO, never by the media id alone: a frame is believed only for ITS OWN group, so
 * a member of one group who names the media id of another group's picture with a key of their own
 * overwrites nothing of it (reviewed 2026-12-30).
 *
 * It mirrors the conversation rows' `imageRef` (the durable copy, persisted with the row) and is
 * filled from them ({@link syncGroupImageRefs}) and by the frame handler the instant a frame is read.
 * Memory only, reactive, and emptied at sign-out ({@link forgetGroupImageRefs}): a key never outlives
 * the session that holds the account.
 */
const refs = new SvelteMap<string, GroupImageRef>();

/** Whether the registry has been filled from the rows once this session: until then an avatar cannot tell a public picture from an encrypted one. */
let ready = $state(false);

const keyOf = (groupId: string, mediaId: string) => `${groupId}\u0000${mediaId}`;

/** Remembers the key material of the picture `mediaId` of group `groupId`. */
export function rememberGroupImageRef(groupId: string, mediaId: string, ref: GroupImageRef): void {
  Log.d('GroupImageRefs', 'remembered a group picture key');
  refs.set(keyOf(groupId, mediaId), ref);
}

/** The key material of `mediaId` in `groupId`, or undefined for a public picture or one not yet read. Reactive. */
export function groupImageRefOf(groupId: string, mediaId: string): GroupImageRef | undefined {
  return refs.get(keyOf(groupId, mediaId));
}

/**
 * Whether the rows have been read into the registry this session. Reactive. An avatar requests a
 * PUBLIC picture only once this is true, so an encrypted id is never asked of the public route (a 404
 * per avatar per launch) in the window before the first sync.
 */
export function groupImageRefsReady(): boolean {
  return ready;
}

/**
 * Makes the registry say what the conversation rows say: every row's key material is held and a key
 * no row holds any more is dropped (a left group, a replaced picture, a sign-out that emptied the
 * map), so the registry never outlives the rows it mirrors.
 */
export function syncGroupImageRefs(
  rows: Iterable<Pick<Conversation, 'id' | 'imageMediaId' | 'imageRef'>>
) {
  const wanted: Record<string, GroupImageRef> = Object.create(null);
  for (const row of rows) {
    if (row.id && row.imageMediaId && row.imageRef) {
      wanted[keyOf(row.id, row.imageMediaId)] = row.imageRef;
    }
  }
  for (const key of refs.keys()) {
    if (!(key in wanted)) refs.delete(key);
  }
  for (const [key, ref] of Object.entries(wanted)) {
    const held = refs.get(key);
    if (!held || held.key !== ref.key) refs.set(key, ref);
  }
  ready = true;
}

/** Empties the registry (sign-out, account erasure). */
export function forgetGroupImageRefs(): void {
  Log.d('GroupImageRefs', `forgot ${refs.size} group picture key(s)`);
  refs.clear();
  ready = false;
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
