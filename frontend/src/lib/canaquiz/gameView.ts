import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import { publicAppOrigin, publicAppUrl } from '$lib/utils/publicAppUrl';
import type { GameMode, GameState, PlayerStanding, RankedPlayer } from './gameTypes';

/** The four answer identities of the mock-up: a colour AND a shape, so colour is never the only cue. */
export const ANSWER_SHAPES = ['triangle', 'diamond', 'circle', 'star'] as const;
export type AnswerShapeName = (typeof ANSWER_SHAPES)[number];

/** Which of the four identities answer `index` wears; the editor allows more than four answers. */
function answerSlot(index: number): number {
  return ((index % ANSWER_SHAPES.length) + ANSWER_SHAPES.length) % ANSWER_SHAPES.length;
}

export function answerShape(index: number): AnswerShapeName {
  return ANSWER_SHAPES[answerSlot(index)];
}

/** The colour token of answer `index`, as a CSS value. */
export function answerColor(index: number): string {
  return `var(--cq-${['a', 'b', 'c', 'd'][answerSlot(index)]})`;
}

/** Text colour on that tile: the yellow one needs the dark ink, the rest take white. */
export function answerInk(index: number): string {
  return answerSlot(index) === 3 ? 'var(--cq-on-accent)' : 'var(--cq-white)';
}

/** What each display mode puts on which screen. */
export interface ModeLayout {
  /** There is a projector screen for the host to cast. */
  projector: boolean;
  /** The question and its answers are drawn on the projector. */
  projectorShowsQuestion: boolean;
  /** The phones carry the prompt and the answer text (otherwise: the four shapes only). */
  phoneShowsText: boolean;
}

/** Server mode to layout: the three modes of the mock-up's chips. */
export function modeLayout(mode: GameMode): ModeLayout {
  Log.d('CANAQUIZ', `layout for mode ${mode}`);
  switch (mode) {
    case 'projector':
      return { projector: true, projectorShowsQuestion: true, phoneShowsText: false };
    case 'projector_phones':
      return { projector: true, projectorShowsQuestion: true, phoneShowsText: true };
    case 'phones':
      return { projector: false, projectorShowsQuestion: false, phoneShowsText: true };
  }
}

/** Remaining milliseconds, read against the SERVER clock (`serverNow` is when the state was drawn). */
export function remainingMs(
  state: Pick<GameState, 'serverNow' | 'closesAt'>,
  elapsedSinceFetchMs: number
): number {
  if (state.closesAt == null) return 0;
  return Math.max(0, state.closesAt - state.serverNow - elapsedSinceFetchMs);
}

/**
 * The 3-2-1 before a timed question: seconds until it opens (3, 2, 1), or null when the question
 * is open (or has no count: a slide, an untimed question, any other status). Read against the
 * SERVER clock, like {@link remainingMs}.
 */
export function countSecondsLeft(
  state: Pick<GameState, 'status' | 'serverNow' | 'openedAt' | 'question'>,
  elapsedSinceFetchMs: number
): number | null {
  if (state.status !== 'question' || state.openedAt == null) return null;
  if (state.question?.kind === 'slide') return null;
  const left = state.openedAt - state.serverNow - elapsedSinceFetchMs;
  if (left <= 0) return null;
  return Math.ceil(left / 1000);
}

/** Share of the time left, 0..1, for the ring and the phone's bar. */
export function timeFraction(remaining: number, limitSec: number): number {
  if (limitSec <= 0) return 0;
  return Math.min(1, Math.max(0, remaining / (limitSec * 1000)));
}

/** The ring's colour: teal, then yellow under two thirds, then coral under a third. */
export function ringColor(fraction: number): string {
  if (fraction < 0.33) return 'var(--cq-a)';
  if (fraction < 0.66) return 'var(--cq-d)';
  return 'var(--cq-c)';
}

/** The last five seconds pulse. */
export function isHurry(remaining: number): boolean {
  return remaining > 0 && remaining <= 5000;
}

/** Width of a leaderboard row: the leader fills the line, nobody is narrower than 52%. */
export function barWidthPct(points: number, max: number): number {
  if (max <= 0) return 52;
  return Math.max(52, Math.round((points / max) * 100));
}

/** A player's French/English ordinal comes from Paraglide; 1 is "1er", others "Ne". */
export function rankLabel(rank: number): string {
  return rank === 1 ? m.canaquiz_game_rank_first() : m.canaquiz_game_rank_nth({ rank });
}

export type StandingLine =
  | { kind: 'leader'; name: string; points: number }
  | { kind: 'tied'; name: string }
  | { kind: 'behind'; name: string; points: number; rank: number }
  | { kind: 'none' };

/**
 * The line under a player's rank on their phone. The leader sees the lead over the player behind,
 * everybody else the gap to the one just ahead - NEVER a gap to the last player, because nobody is
 * shown last (the server never names them).
 */
export function standingLine(me: PlayerStanding | null): StandingLine {
  if (!me) {
    Log.d('CANAQUIZ', 'standing: no standing yet');
    return { kind: 'none' };
  }
  if (me.rank === 1 || !me.gapUp) {
    if (me.leadOver) {
      // `points` IS the lead (server contract): never subtract it from our own total again.
      const lead = me.leadOver.points;
      Log.d('CANAQUIZ', 'standing: leading');
      return lead === 0
        ? { kind: 'tied', name: me.leadOver.name }
        : { kind: 'leader', name: me.leadOver.name, points: lead };
    }
    return { kind: 'none' };
  }
  const gap = me.gapUp.points;
  if (gap <= 0) return { kind: 'tied', name: me.gapUp.name };
  return { kind: 'behind', name: me.gapUp.name, points: gap, rank: me.rank - 1 };
}

/** A pseudonym the host hid arrives empty: the neutral label stands in for it. */
function shownName(name: string): string {
  return name ? name : m.canaquiz_game_name_hidden();
}

/** Localised standing sentence; null when there is nothing to say. */
export function standingText(line: StandingLine): string | null {
  switch (line.kind) {
    case 'leader':
      return m.canaquiz_game_lead_over({ points: line.points, name: shownName(line.name) });
    case 'tied':
      return m.canaquiz_game_tied_with({ name: shownName(line.name) });
    case 'behind':
      return m.canaquiz_game_behind({
        points: line.points,
        name: shownName(line.name),
        rank: rankLabel(line.rank),
      });
    default:
      return null;
  }
}

/** The ranking as the projector draws it: ordered by points, and never a "last" row. */
export function rankedRows(top: RankedPlayer[]): RankedPlayer[] {
  return [...top].sort((a, b) => b.points - a.points || a.rank - b.rank);
}

/** Podium columns in display order: second, first, third. Missing places are dropped. */
export function podiumColumns(
  top: RankedPlayer[]
): Array<{ player: RankedPlayer; place: 1 | 2 | 3 }> {
  const sorted = rankedRows(top);
  const order: Array<1 | 2 | 3> = [2, 1, 3];
  const out: Array<{ player: RankedPlayer; place: 1 | 2 | 3 }> = [];
  for (const place of order) {
    const player = sorted[place - 1];
    if (player) out.push({ player, place });
  }
  return out;
}

/** Podium block height in cqw: first tallest. */
export function podiumHeight(place: 1 | 2 | 3): number {
  return place === 1 ? 16 : place === 2 ? 11 : 7.5;
}

/**
 * Which of the phone's final headlines a player gets. "Podium" comes from the server's `onPodium`
 * (the rule that draws the projector's podium: the lowest score and everyone tied with it are never
 * on it), not from the rank: [1915, 934, 0] has two places, and the third player is thanked.
 */
export function podiumHeadline(me: PlayerStanding | null): 'win' | 'podium' | 'thanks' {
  if (!me) return 'thanks';
  if (me.rank === 1) return 'win';
  return me.onPodium ? 'podium' : 'thanks';
}

/**
 * What the pill under the score of a phone's ranking screen says. A rank when the server shows the field size;
 * otherwise (nobody is shown last) an encouragement while the game goes on, and, after the LAST question, a line
 * that is true of a finished game: "everything is still open" would no longer be.
 */
export function rankingNote(
  me: PlayerStanding | null,
  isLastQuestion: boolean
): 'rank' | 'encourage' | 'last' {
  if (me && me.of != null) return 'rank';
  return isLastQuestion ? 'last' : 'encourage';
}

/** Which phone screen a state calls for; one function so screens and tests agree. */
export type PhoneView =
  | 'removed'
  | 'count'
  | 'lobby'
  | 'question'
  | 'sent'
  | 'reveal'
  | 'slide'
  | 'ranking'
  | 'finished';

export function phoneView(state: GameState, elapsedSinceFetchMs = 0): PhoneView {
  if (state.me?.removed) {
    Log.d('CANAQUIZ', 'phone view: removed by the host');
    return 'removed';
  }
  if (countSecondsLeft(state, elapsedSinceFetchMs) != null) return 'count';
  switch (state.status) {
    case 'lobby':
      return 'lobby';
    case 'question':
      if (state.question?.kind === 'slide') return 'slide';
      return state.me?.answered ? 'sent' : 'question';
    case 'reveal':
      return state.question?.kind === 'slide' ? 'slide' : 'reveal';
    case 'ranking':
      return 'ranking';
    case 'finished':
      return 'finished';
  }
}

/** The host's next move from a state: what the button says and the `from` the server demands. */
export function hostNext(state: GameState): {
  from: GameState['status'];
  /** A brainstorm only: the step the screen shows, so a tap on a step the game left is refused. */
  phase?: NonNullable<GameState['brainstorm']>['phase'];
  label: 'start' | 'reveal' | 'ranking' | 'next' | 'finish' | 'group' | 'vote';
} {
  switch (state.status) {
    case 'lobby':
      return { from: 'lobby', label: 'start' };
    case 'question':
      // A brainstorm is ONE question in three steps: the same `next` moves collect, group, vote, reveal.
      if (state.question?.kind === 'brainstorm') {
        const phase = state.brainstorm?.phase;
        return {
          from: 'question',
          ...(phase ? { phase } : {}),
          label: phase === 'collect' ? 'group' : phase === 'group' ? 'vote' : 'reveal',
        };
      }
      return { from: 'question', label: state.question?.kind === 'slide' ? 'next' : 'reveal' };
    case 'reveal':
      return { from: 'reveal', label: 'ranking' };
    case 'ranking':
      return {
        from: 'ranking',
        label: state.index + 1 >= state.questionCount ? 'finish' : 'next',
      };
    case 'finished':
      return { from: 'finished', label: 'finish' };
  }
}

/** A stable 32-bit seed from a string, so a guest's default character is the same on every screen. */
export function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A small deterministic generator (mulberry32). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface ConfettiPiece {
  left: number;
  delay: number;
  duration: number;
  size: number;
  color: string;
  spin: number;
}

const CONFETTI_COLORS = [
  'var(--cq-a)',
  'var(--cq-b)',
  'var(--cq-c)',
  'var(--cq-d)',
  'var(--cq-confetti-pink)',
  'var(--cq-blue)',
  'var(--cq-white)',
];

/** `count` confetti pieces from a seeded generator, so a render and its test agree. */
export function confettiPieces(count: number, rng: () => number): ConfettiPiece[] {
  return Array.from({ length: count }, (_, i) => ({
    left: rng() * 100,
    delay: rng() * 1.2,
    duration: 2.6 + rng() * 2.2,
    size: 0.7 + rng() * 0.9,
    color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
    spin: (rng() - 0.5) * 900,
  }));
}

/**
 * Where a guest joins, for the host lobby: the host name shown in "Rejoins sur ..." and the URL the
 * QR encodes. Both come from the configured PUBLIC web origin, never from `location`: inside the
 * native app the page origin is the Tauri origin (`tauri.localhost`), which no guest can open.
 */
export function joinTarget(code: string): { host: string; url: string } {
  const origin = publicAppOrigin();
  let host = origin;
  try {
    host = new URL(origin).host;
  } catch (err) {
    Log.w('CANAQUIZ', 'public origin is not a URL, the join line shows it as is', err);
  }
  Log.d('CANAQUIZ', 'join target resolved');
  return { host, url: publicAppUrl(`/q?code=${encodeURIComponent(code)}`) };
}
