/**
 * "VOIR EN TANT QUE" (owner, 2026-12-19, docs/wiki/decisions/2026-12-19/admin-view-as-no-trace.md):
 * a platform admin reads the feeds as one member's audience draws them, to check the audience rules
 * on real data. Posts only - never a message: the server cannot read those, and this module has no
 * route to them. READ-ONLY (every call is a GET) and NO TRACE: nothing here logs, stores or sends
 * the member's id anywhere but the one request, and the nginx access log drops that query.
 */
import { m } from '$lib/paraglide/messages';
import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import type { PostEntity } from '$lib/posts/api';

/** The chronological feeds the tool may read; the ranked "Pour toi" is never one (it writes a snapshot). */
export const VIEW_AS_FEEDS = ['all', 'followed', 'custom', 'associations', 'reels'] as const;
export type ViewAsFeed = (typeof VIEW_AS_FEEDS)[number];

/** How many rows a page holds. */
export const VIEW_AS_PAGE_SIZE = 20;

/** A feed row with the doors that open it to the member, as the server names them. */
export type ViewAsPost = PostEntity & { viewAsReasons?: string[] };

/** The label of a feed tab. */
export function feedLabel(feed: ViewAsFeed): string {
  switch (feed) {
    case 'all':
      return m.admin_viewas_feed_all();
    case 'followed':
      return m.admin_viewas_feed_followed();
    case 'custom':
      return m.admin_viewas_feed_custom();
    case 'associations':
      return m.admin_viewas_feed_associations();
    case 'reels':
      return m.admin_viewas_feed_reels();
  }
}

/** The plain-words name of a door the server reports; an unknown name is shown as sent, never dropped. */
export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'anonymous':
      return m.admin_viewas_reason_anonymous();
    case 'cohort':
      return m.admin_viewas_reason_cohort();
    case 'author':
      return m.admin_viewas_reason_author();
    case 'shared_space':
      return m.admin_viewas_reason_shared_space();
    case 'personal_republication':
      return m.admin_viewas_reason_personal_republication();
    case 'follower':
      return m.admin_viewas_reason_follower();
    case 'repost_personal':
    case 'repost_entity':
      return m.admin_viewas_reason_repost();
    case 'association':
      return m.admin_viewas_reason_association();
    case 'staff_campus':
      return m.admin_viewas_reason_staff_campus();
    case 'republication':
      return m.admin_viewas_reason_republication();
    default:
      Log.w(`admin.viewAs unknown reason "${reason.slice(0, 30)}": shown as sent`);
      return reason;
  }
}

/**
 * One page of `feed` as member `memberId` is served it, or `null` when the server refused or failed
 * (logged WITHOUT the member). A GET, with the member in the query only.
 */
export async function fetchViewAsPage(
  memberId: string,
  feed: ViewAsFeed,
  offset: number
): Promise<ViewAsPost[] | null> {
  Log.d(`admin.viewAs fetch ${feed} offset=${offset}`);
  try {
    const query = new URLSearchParams({
      asUserId: memberId,
      feed,
      limit: String(VIEW_AS_PAGE_SIZE),
      offset: String(offset),
    });
    const res = await apiFetch(`${socialUrl()}/api/posts/admin/view-as?${query}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { posts?: ViewAsPost[] };
    return Array.isArray(body.posts) ? body.posts : [];
  } catch (e) {
    Log.w(`admin.viewAs fetch ${feed} failed - the page says so`, e);
    return null;
  }
}
