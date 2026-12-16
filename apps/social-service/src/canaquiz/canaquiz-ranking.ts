import { CANAQUIZ_PODIUM_SIZE, CANAQUIZ_TOP_SIZE } from './canaquiz-game.constants';

/** What the ranking reads of a player. */
export interface RankablePlayer {
  id: string;
  name: string;
  points: number;
  streak: number;
  joinedAt: Date;
  /** The host hid this pseudonym: the ranking carries no name for it (see {@link rankPlayers}). */
  nameHidden?: boolean;
}

/** Someone a gap is measured to: the player ahead, or the one the leader leads. */
export interface GapTo {
  playerId: string;
  name: string;
  /** Always >= 0: the points that separate the two. */
  points: number;
}

/** One player's own line of the ranking: rank only (never a total, never "last"), points, streak, gap. */
export interface PlayerStanding {
  rank: number;
  points: number;
  streak: number;
  /** The player just above, and the points to catch them; null for a leader. */
  gapUp: GapTo | null;
  /** For a leader only: the lead over the second; null otherwise or when alone. Never a gap DOWN. */
  leadOver: GapTo | null;
  /**
   * How many players are in the game ("Tu es 2e sur 8"), or null for a player holding the lowest
   * points while someone holds more: "n" beside a rank equal to n would designate the last one, which
   * the charter forbids, so that player is never told n.
   */
  of: number | null;
  /**
   * Whether this player stands on the podium the projector draws: the SAME `topOf(ranked, 3)` rule as
   * the finished state, so the phone never re-derives it (the lowest score is never on it, and the
   * podium is shortened to players - 1). The phone words "you are on the podium" from this alone.
   */
  onPodium: boolean;
}

/** The player count a standing may carry: see {@link PlayerStanding.of}. */
export function fieldSizeFor(ranked: readonly RankedPlayer[], points: number): number | null {
  if (ranked.length <= 1) return ranked.length;
  const min = Math.min(...ranked.map((p) => p.points));
  const max = Math.max(...ranked.map((p) => p.points));
  return points === min && max > min ? null : ranked.length;
}

export interface RankedPlayer {
  rank: number;
  playerId: string;
  name: string;
  points: number;
  streak: number;
  /** Present (true) only when the host hid the name; `name` is then empty and the client words it. */
  nameHidden?: true;
}

/**
 * Most points first; equal points share a rank (1, 1, 3) and keep the order of joining. THE ONE PLACE
 * a hidden pseudonym is masked: every list, gap and neighbour built from the ranking inherits an empty
 * name, so no consumer can forget (hidden text never reaches another client, a ranking or a result).
 */
export function rankPlayers(players: readonly RankablePlayer[]): RankedPlayer[] {
  const sorted = [...players].sort(
    (a, b) =>
      b.points - a.points || a.joinedAt.getTime() - b.joinedAt.getTime() || a.id.localeCompare(b.id)
  );
  let rank = 0;
  return sorted.map((p, i) => {
    if (i === 0 || p.points !== sorted[i - 1].points) rank = i + 1;
    return {
      rank,
      playerId: p.id,
      name: p.nameHidden ? '' : p.name,
      points: p.points,
      streak: p.streak,
      ...(p.nameHidden ? { nameHidden: true as const } : {}),
    };
  });
}

/**
 * The head of the ranking, for the screen: at most `size` entries (default the top 5), and NEVER a
 * player holding the lowest points (charter: nobody is shown last). Everyone tied at the bottom is
 * last, so all of them are left out: [10, 0, 0] lists the leader only, [10, 10, 0] the two leaders,
 * and with 2 players only the leader shows. The exception is a field with nobody behind the leader
 * (alone, or all level): there is no "last", and hiding them left the host with an empty ranking and
 * an empty podium.
 */
export function topOf(ranked: readonly RankedPlayer[], size = CANAQUIZ_TOP_SIZE): RankedPlayer[] {
  if (ranked.length === 0) return [];
  const lowest = Math.min(...ranked.map((p) => p.points));
  const level = ranked.every((p) => p.points === lowest);
  return (level ? [...ranked] : ranked.filter((p) => p.points > lowest)).slice(0, size);
}

/**
 * One player's standing. `GapTo.points` IS THE GAP ITSELF (never the neighbour's total). THE GAP IS ALWAYS TOWARD THE ONE AHEAD, or the lead over the second for the
 * leader: the charter forbids designating anyone as last, so nothing is computed downward from a
 * player and no total is exposed (the client decides what to draw from the rank alone).
 */
export function standingOf(
  ranked: readonly RankedPlayer[],
  playerId: string
): PlayerStanding | null {
  const index = ranked.findIndex((p) => p.playerId === playerId);
  if (index < 0) return null;
  const me = ranked[index];
  const onPodium = topOf(ranked, CANAQUIZ_PODIUM_SIZE).some((p) => p.playerId === playerId);
  const toGap = (p: RankedPlayer, points: number): GapTo => ({
    playerId: p.playerId,
    name: p.name,
    points,
  });
  if (me.rank > 1) {
    // The nearest player strictly ahead: the last of those above me whose points are higher.
    const ahead = ranked
      .slice(0, index)
      .reverse()
      .find((p) => p.points > me.points);
    return {
      rank: me.rank,
      points: me.points,
      streak: me.streak,
      gapUp: ahead ? toGap(ahead, ahead.points - me.points) : null,
      leadOver: null,
      of: fieldSizeFor(ranked, me.points),
      onPodium,
    };
  }
  const other = ranked.find((p) => p.playerId !== playerId);
  return {
    rank: me.rank,
    points: me.points,
    streak: me.streak,
    gapUp: null,
    leadOver: other ? toGap(other, me.points - other.points) : null,
    of: fieldSizeFor(ranked, me.points),
    onPodium,
  };
}
