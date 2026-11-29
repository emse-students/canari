/**
 * THIS PAGE'S IDENTITY AMONG THE BROWSER TABS OF ONE PROFILE.
 *
 * One id per page load: the tab-leader election names itself with it (`tabLeader.ts`), and the
 * in-app log tags every line with its first characters. Tabs share the log's IndexedDB, so the
 * lines of the leader and of a follower interleave in one export, and a leader reload followed by
 * a selection landing in "the" tab could not be placed in either (owner's web log of 1.8.3,
 * 2026-11-28). A reload is a new page, so it is a new id - which is what the log must show.
 *
 * A Tauri WebView is one page with no sibling tab, so it carries no tag: a constant on every line
 * would be noise.
 */
import { isTauriRuntime } from './tauriRuntime';

/** The full id, compared across tabs by the leader election. */
export const TAB_ID: string = crypto.randomUUID();

/** The log tag of this page - `[tab ab12] ` in a browser tab, '' in the Tauri WebView. */
export function tabLogTag(): string {
  return isTauriRuntime() ? '' : `[tab ${TAB_ID.slice(0, 4)}] `;
}
