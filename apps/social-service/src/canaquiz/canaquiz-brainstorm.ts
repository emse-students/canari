import {
  CANAQUIZ_BRAINSTORM_FUZZY_MIN_LENGTH,
  CANAQUIZ_BRAINSTORM_TOP,
  CANAQUIZ_BRAINSTORM_VOTES,
  CANAQUIZ_MAX_BRAINSTORM_IDEAS,
  CANAQUIZ_MAX_BRAINSTORM_IDEA_INPUT,
  CANAQUIZ_MAX_BRAINSTORM_IDEA_LENGTH,
} from './canaquiz-game.constants';
import { stripInvisible } from './canaquiz-question';

/**
 * The brainstorm question (slice 4, owner design of 2026-11-19, steps taken 2026-12-31): collect,
 * group, vote. Everything here is PURE: the grouping, the judging of what a player sends, the
 * tally and the top. No AI and no third party (independence principle): grouping is a normalised
 * key plus an edit distance of one.
 */

/** An idea as the pure functions read it. */
export interface IdeaRow {
  id: string;
  playerId: string;
  text: string;
  groupId: number;
  hidden: boolean;
}

/** A group of ideas as the screens draw it. */
export interface IdeaGroup {
  groupId: number;
  /** The first visible idea's text, the label of the group. */
  text: string;
  /** Visible ideas, in the order they were sent. */
  ideaIds: string[];
  /** Distinct players who wrote at least one visible idea of the group. */
  authors: string[];
}

/** An idea in its comparison form: lower case, accents and punctuation dropped, one space between words. */
export function ideaKey(text: string): string {
  return stripInvisible(text)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when `a` and `b` differ by exactly one insertion, deletion or substitution (not zero). */
function oneEditApart(a: string, b: string): boolean {
  if (a === b) return false;
  const la = [...a];
  const lb = [...b];
  if (Math.abs(la.length - lb.length) > 1) return false;
  let i = 0;
  while (i < la.length && i < lb.length && la[i] === lb[i]) i++;
  if (la.length === lb.length) return la.slice(i + 1).join('') === lb.slice(i + 1).join('');
  const [long, short] = la.length > lb.length ? [la, lb] : [lb, la];
  return long.slice(i + 1).join('') === short.slice(i).join('');
}

/** Whether two keys name the same idea: identical, or one typo apart when both are long enough. */
export function nearIdentical(a: string, b: string): boolean {
  if (a === b) return true;
  const min = CANAQUIZ_BRAINSTORM_FUZZY_MIN_LENGTH;
  return [...a].length >= min && [...b].length >= min && oneEditApart(a, b);
}

/**
 * Groups ideas by their keys: the group id of each idea (same order as the input) is the position of
 * the first idea of its group, so it is stable and unique. Equal keys are merged first, so the pair
 * comparison runs on DISTINCT keys only. Ideas with an empty key (only punctuation) stay alone.
 */
export function autoGroup(keys: readonly string[]): number[] {
  const first = new Map<string, number>();
  keys.forEach((k, i) => {
    if (k && !first.has(k)) first.set(k, i);
  });
  const distinct = [...first.keys()];
  const parent = new Map<string, string>(distinct.map((k) => [k, k]));
  const find = (k: string): string => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(k, root);
    return root;
  };
  for (let i = 0; i < distinct.length; i++) {
    for (let j = i + 1; j < distinct.length; j++) {
      if (nearIdentical(distinct[i], distinct[j])) {
        const ri = find(distinct[i]);
        const rj = find(distinct[j]);
        if (ri !== rj) {
          // The earlier first idea keeps the group id.
          if ((first.get(ri) as number) <= (first.get(rj) as number)) parent.set(rj, ri);
          else parent.set(ri, rj);
        }
      }
    }
  }
  return keys.map((k, i) => (k ? (first.get(find(k)) as number) : i));
}

/** One idea as a player sends it, in its stored form (invisible characters dropped, one space between words). */
export function ideaText(raw: string): string {
  return stripInvisible(raw).trim().replace(/\s+/g, ' ');
}

/**
 * Judges what a player sends in the collect step: `{ ideas: string[] }`, 1 to 5 texts of at most 100
 * characters (counted in code points), blank and punctuation-only ones dropped, an idea repeated by
 * the same player kept once. Null when the shape does not fit or nothing usable is left.
 */
export function judgeIdeas(raw: unknown): string[] | null {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  const list = input?.ideas;
  if (!Array.isArray(list) || list.length < 1 || list.length > CANAQUIZ_MAX_BRAINSTORM_IDEAS) {
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string' || item.length > CANAQUIZ_MAX_BRAINSTORM_IDEA_INPUT) return null;
    const text = ideaText(item);
    if (!text || /^[\p{P}\p{Z}]*$/u.test(text)) continue;
    if ([...text].length > CANAQUIZ_MAX_BRAINSTORM_IDEA_LENGTH) return null;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out.length > 0 ? out : null;
}

/** Judges a vote: `{ groups: number[] }`, 1 to 3 distinct whole group ids. Null when it does not fit. */
export function judgeVotes(raw: unknown): number[] | null {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  const list = input?.groups;
  if (!Array.isArray(list) || list.length < 1 || list.length > CANAQUIZ_BRAINSTORM_VOTES) {
    return null;
  }
  if (!list.every((g) => Number.isInteger(g) && (g as number) >= 0)) return null;
  const groups = list as number[];
  return new Set(groups).size === groups.length ? groups : null;
}

/** The visible groups of a question's ideas, by group id; groups whose every idea is hidden are left out. */
export function groupsOf(ideas: readonly IdeaRow[]): IdeaGroup[] {
  const by = new Map<number, IdeaGroup>();
  for (const idea of ideas) {
    if (idea.hidden) continue;
    const g = by.get(idea.groupId) ?? {
      groupId: idea.groupId,
      text: idea.text,
      ideaIds: [],
      authors: [],
    };
    g.ideaIds.push(idea.id);
    if (!g.authors.includes(idea.playerId)) g.authors.push(idea.playerId);
    by.set(idea.groupId, g);
  }
  return [...by.values()].sort((a, b) => a.groupId - b.groupId);
}

/** A group that earned points: its votes and the players who wrote it. */
export interface TopGroup extends IdeaGroup {
  votes: number;
}

/**
 * The most voted groups, at most {@link CANAQUIZ_BRAINSTORM_TOP}: a group with no vote earns nothing,
 * and a tie is broken by the order the groups were first written (lowest group id), so the result
 * never depends on the order rows are read.
 */
export function topGroups(
  groups: readonly IdeaGroup[],
  votes: readonly { playerId: string; groupId: number }[]
): TopGroup[] {
  const count = new Map<number, number>();
  for (const v of votes) count.set(v.groupId, (count.get(v.groupId) ?? 0) + 1);
  return groups
    .map((g) => ({ ...g, votes: count.get(g.groupId) ?? 0 }))
    .filter((g) => g.votes > 0)
    .sort((a, b) => b.votes - a.votes || a.groupId - b.groupId)
    .slice(0, CANAQUIZ_BRAINSTORM_TOP);
}

/** What the reveal and the results show of a brainstorm: the top groups, never who wrote them. */
export interface BrainstormReveal {
  ideaCount: number;
  groupCount: number;
  top: { groupId: number; text: string; votes: number; ideaCount: number }[];
}

/** Builds the {@link BrainstormReveal} of a closed brainstorm from its visible ideas and votes. */
export function brainstormReveal(
  ideas: readonly IdeaRow[],
  votes: readonly { playerId: string; groupId: number }[]
): BrainstormReveal {
  const groups = groupsOf(ideas);
  return {
    ideaCount: groups.reduce((n, g) => n + g.ideaIds.length, 0),
    groupCount: groups.length,
    top: topGroups(groups, votes).map((g) => ({
      groupId: g.groupId,
      text: g.text,
      votes: g.votes,
      ideaCount: g.ideaIds.length,
    })),
  };
}

/**
 * Whether a host's "next" was tapped on a screen the game has already left. `from` is the status the
 * screen showed; `phase` is the brainstorm step it showed, sent by newer clients only. With no `phase`
 * (an older client) only the status is compared, as before; with one, a step that moved on (a timer
 * closed the collect step, say) makes the tap stale, so it can never skip the step nobody looked at.
 */
export function hostViewIsStale(
  from: string,
  phase: string | undefined,
  status: string,
  gamePhase: string | null
): boolean {
  if (from !== status) return true;
  return phase !== undefined && phase !== (gamePhase ?? '');
}
