/**
 * The pure half of the "who reacted" surface: turns the reactions of ONE post or message into the
 * tabs and rows the dialog draws. Posts hand it `userId -> type` inverted into groups, the chat
 * hands it `emoji -> userIds`; both then share ONE ordering, ONE block rule and ONE page size, so
 * the surfaces cannot drift (the old tooltip existed twice, once per surface).
 */
import { Log } from '$lib/utils/Log';

/** Everyone who chose one reaction. `key` is what the caller toggles (a post type or an emoji). */
export interface ReactorGroup {
  key: string;
  emoji: string;
  /** The reaction's own name where it has one (posts); chat reactions have none. */
  label?: string;
  userIds: string[];
}

export interface ReactorRow {
  userId: string;
  /** The group the person reacted with - the "All" tab shows its emoji. */
  key: string;
  emoji: string;
  /** The reader's own reaction: listed first and removable. */
  own: boolean;
}

export interface ReactorTab {
  /** `all` for the first tab, else the group's key. */
  key: string;
  /** `null` for the "All" tab. */
  emoji: string | null;
  count: number;
  rows: ReactorRow[];
}

export const ALL_TAB_KEY = 'all';
/** Rows drawn before "Show more": the list is already in memory, this only bounds the DOM. */
export const REACTORS_PAGE_SIZE = 30;
/** Names named in the hover preview before "and N others". */
export const PREVIEW_NAMES = 3;

export interface ReactorFilter {
  currentUserId?: string | null;
  /** A blocked account is never listed (moderation-and-blocking): the dialog is not a way around it. */
  isBlocked: (userId: string) => boolean;
}

/**
 * The visible people of each group: blocked accounts removed, the reader first, no duplicates.
 * A group left empty by the filter disappears, so a tab never reads "0".
 */
export function visibleGroups(groups: ReactorGroup[], filter: ReactorFilter): ReactorGroup[] {
  const out: ReactorGroup[] = [];
  for (const g of groups) {
    const seen = new Set<string>();
    const ids = g.userIds.filter((id) => {
      if (!id || seen.has(id)) return false;
      seen.add(id);
      if (id !== filter.currentUserId && filter.isBlocked(id)) {
        Log.d('reactors.visibleGroups: blocked reactor hidden', { key: g.key });
        return false;
      }
      return true;
    });
    if (ids.length === 0) continue;
    ids.sort((a, b) => Number(b === filter.currentUserId) - Number(a === filter.currentUserId));
    out.push({ ...g, userIds: ids });
  }
  // Most chosen first; `sort` is stable, so ties keep arrival order.
  return out.sort((a, b) => b.userIds.length - a.userIds.length);
}

/** "All" plus one tab per reaction, each with its count; the reader's own row leads every tab. */
export function buildReactorTabs(groups: ReactorGroup[], filter: ReactorFilter): ReactorTab[] {
  const visible = visibleGroups(groups, filter);
  const rowOf = (g: ReactorGroup, userId: string): ReactorRow => ({
    userId,
    key: g.key,
    emoji: g.emoji,
    own: userId === filter.currentUserId,
  });
  const perGroup = visible.map((g) => ({
    key: g.key,
    emoji: g.emoji,
    rows: g.userIds.map((id) => rowOf(g, id)),
  }));
  const all = perGroup.flatMap((t) => t.rows);
  // Own reactions first across groups too (stable partition).
  const allRows = [...all.filter((r) => r.own), ...all.filter((r) => !r.own)];
  return [
    { key: ALL_TAB_KEY, emoji: null, count: allRows.length, rows: allRows },
    ...perGroup.map((t) => ({ ...t, count: t.rows.length })),
  ];
}
