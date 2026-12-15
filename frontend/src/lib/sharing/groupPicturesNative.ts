import { invoke } from '@tauri-apps/api/core';
import { galleryCommand } from '$lib/services/galleryCommands';
import { isAndroidTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import type { Conversation } from '$lib/types';

/**
 * The picture of each group, stated to the native notification path (2026-12-15).
 *
 * A group message notification's header circle must show the GROUP, never the sender. A push posted
 * with the app closed cannot ask this WebView which public media object is a group's image, so the
 * page states it here: group id -> media id, for EVERY group row it holds, with the lifetime of the
 * sealed group names (`groupNameMirror.ts`): the whole set restated on change, erased at sign-out
 * with the conversation shortcuts. It is deliberately NOT part of the share suggestions, a top-5
 * list the member may switch off. See `docs/wiki/frontend/sharing.md`.
 */

/** A media id as the native side keeps and fetches it: a plain token. */
const MEDIA_ID = /^[A-Za-z0-9_-]{1,200}$/;

/** The picture id of each group row that has one, by group id; salons and direct chats are absent. */
export function heldGroupPictures(
  conversations: Iterable<[string, Conversation]>
): Record<string, string> {
  const pictures: Record<string, string> = {};
  for (const [id, row] of conversations) {
    // A row with no type is a group: the reading every other site makes (`conversationType ?? 'group'`).
    if ((row.conversationType ?? 'group') !== 'group') continue;
    const media = row.imageMediaId?.trim();
    if (!media || !MEDIA_ID.test(media)) continue;
    pictures[id] = media;
  }
  return pictures;
}

/** The signature last stated, or null when the native side holds nothing known. */
let lastStated: string | null = null;
let chain: Promise<void> = Promise.resolve();
/** Bumped by every erase: a statement queued before it is stale and must not reach native. */
let generation = 0;

/**
 * States `pictures` (from {@link heldGroupPictures}) to the native side, once per change. A failed
 * statement is logged and forgotten, so the next change (or the next session) states it again.
 * Android only: iOS draws no group image in its notifications, so nothing is stated there at all.
 */
export function publishGroupPictures(pictures: Record<string, string>): Promise<void> {
  if (!isAndroidTauriRuntime()) return Promise.resolve();
  const queuedAt = generation;
  const signature = JSON.stringify(Object.entries(pictures).sort(([a], [b]) => a.localeCompare(b)));
  chain = chain.then(async () => {
    if (queuedAt !== generation) {
      Log.d('GroupPictures', 'statement queued before a sign-out erase - dropped, not stated');
      return;
    }
    if (signature === lastStated) {
      Log.d('GroupPictures', 'unchanged - nothing stated');
      return;
    }
    try {
      const held = await invoke<number>(galleryCommand('publishGroupPictures'), { pictures });
      // An erase that ran while the call was in flight wins: what native holds is unknown again.
      if (queuedAt === generation) lastStated = signature;
      Log.d(
        'GroupPictures',
        `stated ${Object.keys(pictures).length} group picture(s), ${held} held`
      );
    } catch (err) {
      lastStated = null;
      console.error('[group-pictures] the statement failed - stated again at the next change', err);
    }
  });
  return chain;
}

/**
 * The native copy was erased (sign-out): forget what was stated, so the next session states its own
 * set again even if it equals the last one.
 */
export function forgetStatedGroupPictures(): void {
  generation++;
  lastStated = null;
  Log.d('GroupPictures', 'statement state reset after the erase');
}

/** Test seam: a fresh process. */
export function resetGroupPicturesStateForTests(): void {
  lastStated = null;
  generation = 0;
  chain = Promise.resolve();
}
