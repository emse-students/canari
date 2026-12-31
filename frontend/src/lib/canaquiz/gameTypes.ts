/** The wire shapes of a live CanaQuiz game, as `GET games/:id/state` answers them (slice 3). */

export type GameStatus = 'lobby' | 'question' | 'reveal' | 'ranking' | 'finished';
export type GameMode = 'projector' | 'projector_phones' | 'phones';
type QuestionKind =
  | 'multiple_choice'
  | 'true_false'
  | 'typed_answer'
  | 'ordering'
  | 'slider'
  | 'poll'
  | 'word_cloud'
  | 'open_answer'
  | 'scale'
  | 'pin'
  | 'drop_pin'
  | 'brainstorm'
  | 'slide';

/** A question as a player may see it: never the answer key. */
interface PublicQuestion {
  kind: QuestionKind;
  prompt: string;
  points: number;
  timeLimitSec: number;
  multi?: boolean;
  choices?: string[];
  /** Parallel to `choices`: each answer's public image route or null; absent when no answer has one. */
  choiceImages?: (string | null)[];
  /** Ordering: the items in the order they are SHOWN; an answer lists positions in this list. */
  items?: string[];
  /** Slider: the bounds the thumb moves within. */
  min?: number;
  max?: number;
  /** Scale: the words under the two ends (empty when none) and the net promoter variant. */
  minLabel?: string;
  maxLabel?: string;
  nps?: boolean;
  body?: string | null;
  /** The question's image (a public media route) and its text alternative. */
  imageUrl?: string;
  imageAlt?: string;
}

/** What a question turned out to be, shown at the reveal. */
interface RevealView {
  index: number;
  kind: QuestionKind;
  scored: boolean;
  /** Choice indices for a choice question, accepted spellings for a typed one, display positions in the right order for an ordering. */
  correct: number[] | string[] | null;
  counts: number[] | null;
  answered: number;
  correctCount: number;
  /** Host only: the spellings players typed, most frequent first. */
  typed?: Array<{ text: string; count: number; correct: boolean }>;
  /** Host only: how many typed answers the host hid (their text is in no list). */
  typedHidden?: number;
  /** Scale: the mean of the answers; `counts` has one bar per value from the lowest. */
  average?: number;
  /** Scale, net promoter variant: the three groups and the score (-100 to 100). */
  nps?: { promoters: number; passives: number; detractors: number; score: number };
  /** Slider: the margin around `correct[0]` that earned points; `counts` is a histogram across the range. */
  margin?: number;
  /** Pin: the circle the author drew, as shares of the image (the radius a share of its WIDTH; `ratio` is height over width). */
  area?: { cx: number; cy: number; r: number; ratio: number };
  /** Pin and drop pin: every pin as shares of the image; anonymous. `correct` only for a pin. */
  pins?: Array<{ x: number; y: number; correct?: boolean }>;
  /** Brainstorm: the groups that earned points and the counts, never who wrote them. */
  brainstorm?: BrainstormReveal;
}

/** The result of a brainstorm question: its most voted groups. */
export interface BrainstormReveal {
  ideaCount: number;
  groupCount: number;
  top: Array<{ groupId: number; text: string; votes: number; ideaCount: number }>;
}

/** What a client draws of an open brainstorm (the server decides what each step shows to whom). */
export interface BrainstormState {
  phase: 'collect' | 'group' | 'vote';
  /** Collect: the caller's own ideas once sent. */
  myIdeas?: string[];
  /** Host, collect and group steps: how many ideas exist so far. */
  ideaCount?: number;
  /** Host, group step: every group with its ideas; a hidden idea is listed, marked. */
  groups?: Array<{
    groupId: number;
    ideas: Array<{ ideaId: string; text: string; hidden: boolean }>;
  }>;
  /** Vote step: the groups to choose among; `mine` is a group only the caller wrote (it takes no vote). */
  choices?: Array<{ groupId: number; text: string; ideaCount: number; mine: boolean }>;
}

export interface RankedPlayer {
  playerId: string;
  name: string;
  points: number;
  rank: number;
  streak: number;
  gain?: number;
  /** Points of the player one rank above, when there is one. */
  gapUp?: number | null;
  /** The host hid this pseudonym: `name` is empty, draw the "hidden name" label. */
  nameHidden?: true;
}

interface NeighbourRef {
  playerId: string;
  name: string;
  /** The GAP between the two players (>= 0), as the server sends it - never the neighbour's total. */
  points: number;
}

export interface PlayerStanding {
  rank: number;
  points: number;
  streak: number;
  /** The player just ahead, or null for the leader. */
  gapUp: NeighbourRef | null;
  /** The player just behind, shown only to the leader. */
  leadOver: NeighbourRef | null;
  /** Players in the field, or null when the server keeps it back (nobody is shown last). */
  of: number | null;
  /** On the podium the projector draws (the server's own rule): the only source of "podium". */
  onPodium: boolean;
}

interface GameMe {
  playerId: string;
  name: string;
  answered: boolean;
  /** The host took this player out of the lobby. */
  removed: boolean;
  result: {
    correct: boolean | null;
    gained: number;
    streak: number;
    /** How long the answer took, in ms. */
    answerMs: number | null;
    /** Choices the player picked (a poll shows them back). */
    choices: number[] | null;
  } | null;
}

export interface GameState {
  gameId: string;
  status: GameStatus;
  mode: GameMode;
  code?: string;
  isHost: boolean;
  index: number;
  questionCount: number;
  serverNow: number;
  openedAt: number | null;
  closesAt: number | null;
  question: PublicQuestion | null;
  reveal: RevealView | null;
  ranking: { top: RankedPlayer[]; me: PlayerStanding | null } | null;
  playerCount?: number;
  answeredCount?: number;
  /** A brainstorm question in its collect, group or vote step. */
  brainstorm?: BrainstormState;
  access: { guestsAllowed: boolean; pseudonyms: boolean; joinsClosed: boolean };
  lobbyPlayers?: Array<{ playerId: string; name: string; nameHidden?: true }>;
  characters: Record<string, unknown>;
  me: GameMe | null;
}

/** An answer as the server takes it. */
export type AnswerBody =
  | { choices: number[] }
  | { value: boolean }
  | { text: string }
  | { order: number[] }
  | { value: number }
  | { x: number; y: number }
  | { ideas: string[] }
  | { groups: number[] };

/** One question of the host's results: what was asked and how the room answered (hidden text left out). */
interface QuestionResult {
  index: number;
  question: PublicQuestion;
  reveal: RevealView;
}

/** `GET games/:id/results`: the finished game as the host reads it and the summary PDF is drawn. */
export interface GameResults {
  questions: QuestionResult[];
  ranking: RankedPlayer[];
  /** How many players the ranking leaves out (nobody is shown last): a count, never names. */
  othersCount: number;
  /** Players the host hid: counted, never named. */
  hiddenPlayers: number;
  playerCount: number;
}
