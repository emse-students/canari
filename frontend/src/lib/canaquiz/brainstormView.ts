import { Log } from '$lib/utils/Log';
import type { BrainstormState, GameState } from './gameTypes';

/** Ideas a player may send (once), the length of one (code points) and the votes a player has. */
export const MAX_IDEAS = 5;
export const MAX_IDEA_LENGTH = 100;
export const MAX_VOTES = 3;

/** What a player's phone shows for an open brainstorm question. */
export type BrainstormStep = 'collect' | 'collected' | 'group' | 'vote' | 'voted';

/**
 * The step a PLAYER's phone draws, or null when the state is not an open brainstorm question (a reveal
 * and every other kind are drawn by their own screens). `me.answered` is the server's: in the collect
 * step it means "ideas sent", in the vote step "votes sent".
 */
export function phoneStep(
  game: Pick<GameState, 'status' | 'question' | 'brainstorm' | 'me'>
): BrainstormStep | null {
  if (game.status !== 'question' || game.question?.kind !== 'brainstorm' || !game.brainstorm) {
    return null;
  }
  const answered = game.me?.answered === true;
  switch (game.brainstorm.phase) {
    case 'collect':
      return answered ? 'collected' : 'collect';
    case 'group':
      return 'group';
    case 'vote':
      return answered ? 'voted' : 'vote';
  }
}

/** Length of a text as a person counts it: an emoji is one character, not two. */
export function ideaLength(text: string): number {
  return [...text].length;
}

/**
 * The ideas to send from the input boxes: trimmed, blanks dropped, one copy of a repeat (compared
 * without case), at most {@link MAX_IDEAS}. The server judges again; this only spares a refused send.
 */
export function cleanIdeas(inputs: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of inputs) {
    const text = raw.trim().replace(/\s+/g, ' ');
    if (!text || ideaLength(text) > MAX_IDEA_LENGTH) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === MAX_IDEAS) break;
  }
  Log.d('CANAQUIZ', `brainstorm: ${out.length} idea(s) ready to send`);
  return out;
}

/** Adds the group to the picked votes, or removes it when already picked; a vote past the limit is refused. */
export function toggleVote(picked: readonly number[], groupId: number, votable: boolean): number[] {
  if (picked.includes(groupId)) return picked.filter((g) => g !== groupId);
  if (!votable) {
    Log.d('CANAQUIZ', 'brainstorm: a group of the voter alone takes no vote');
    return [...picked];
  }
  if (picked.length >= MAX_VOTES) {
    Log.d('CANAQUIZ', 'brainstorm: all votes are used');
    return [...picked];
  }
  return [...picked, groupId];
}

/** One group of the host's group step, ready to draw. */
export interface GroupCard {
  groupId: number;
  /** The first shown idea, the label of the group (a group of hidden ideas only reads the first of them). */
  label: string;
  ideas: { ideaId: string; text: string; hidden: boolean }[];
  /** Where an idea of this group may go: every other group, and a group of its own when this one holds several. */
  targets: { groupId: number | null; label: string }[];
}

/** The host's group list: each group with the places its ideas can move to. */
export function groupCards(groups: NonNullable<BrainstormState['groups']>): GroupCard[] {
  const labelOf = (g: (typeof groups)[number]): string =>
    (g.ideas.find((i) => !i.hidden) ?? g.ideas[0])?.text ?? '';
  return groups
    .filter((g) => g.ideas.length > 0)
    .map((g) => ({
      groupId: g.groupId,
      label: labelOf(g),
      ideas: g.ideas,
      targets: [
        ...groups
          .filter((o) => o.groupId !== g.groupId && o.ideas.length > 0)
          .map((o) => ({ groupId: o.groupId as number | null, label: labelOf(o) })),
        ...(g.ideas.length > 1 ? [{ groupId: null, label: '' }] : []),
      ],
    }));
}

/** Players who answered, for the projector counters: the server's `answeredCount`, never below 0. */
export function answeredOf(game: Pick<GameState, 'answeredCount'>): number {
  return Math.max(0, game.answeredCount ?? 0);
}
