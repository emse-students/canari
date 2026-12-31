/** Bounds, states and typed codes of a live CanaQuiz game (slice 2). */

/** The states of a game, in the order a game walks them (see the module page for the transitions). */
export const CANAQUIZ_GAME_STATUSES = [
  'lobby',
  'question',
  'reveal',
  'ranking',
  'finished',
] as const;
export type CanaquizGameStatus = (typeof CANAQUIZ_GAME_STATUSES)[number];

/** Where the host's screen draws the question; the server only stores it for the clients. */
export const CANAQUIZ_GAME_MODES = ['projector', 'projector_phones', 'phones'] as const;
export type CanaquizGameMode = (typeof CANAQUIZ_GAME_MODES)[number];
export const CANAQUIZ_DEFAULT_GAME_MODE: CanaquizGameMode = 'projector_phones';

export const CANAQUIZ_CODE_LENGTH = 6;
/** Attempts to draw a join code free among live games before giving up (a collision is rare). */
export const CANAQUIZ_CODE_ATTEMPTS = 12;
export const CANAQUIZ_MAX_PSEUDONYM_LENGTH = 30;
export const CANAQUIZ_DEFAULT_PSEUDONYM = 'Player';
/** Typed answers are at most this long (the longest accepted answer is 20; the slack absorbs typos). */
export const CANAQUIZ_MAX_TYPED_INPUT_LENGTH = 100;
/** How many players the screen's ranking shows. */
export const CANAQUIZ_TOP_SIZE = 5;
/** How many places the podium has (the finished screen); `topOf` may shorten it, never lengthen it. */
export const CANAQUIZ_PODIUM_SIZE = 3;
/** A game nobody touched for this long is closed so its join code is free again. */
export const CANAQUIZ_STALE_GAME_MS = 12 * 60 * 60 * 1000;

export const CANAQUIZ_BAD_STATE = 'CANAQUIZ_BAD_STATE';
export const CANAQUIZ_QUESTION_CLOSED = 'CANAQUIZ_QUESTION_CLOSED';
export const CANAQUIZ_ANSWER_INVALID = 'CANAQUIZ_ANSWER_INVALID';
export const CANAQUIZ_CODE_UNKNOWN = 'CANAQUIZ_CODE_UNKNOWN';
export const CANAQUIZ_NOT_A_PLAYER = 'CANAQUIZ_NOT_A_PLAYER';
export const CANAQUIZ_EMPTY_QUIZ = 'CANAQUIZ_EMPTY_QUIZ';

/** Failed joins one member may make inside the window before the next attempt is refused (429). */
export const CANAQUIZ_JOIN_FAILURES_MAX = 10;
export const CANAQUIZ_JOIN_FAILURES_WINDOW_MS = 60 * 1000;
export const CANAQUIZ_JOIN_LIMITED = 'CANAQUIZ_JOIN_LIMITED';

/** A visitor's network may fail more joins than a member: a class shares one address (`clientAddress`). */
export const CANAQUIZ_GUEST_JOIN_FAILURES_MAX = 60;
/**
 * ABUSE BOUNDS on SUCCESSFUL guest joins - NOT product limits (owner, 2026-12-14: no visible ceiling
 * on the number of players, and none is shown). One valid code must not let a script mint unlimited
 * players and tokens. Why these numbers (`docs/wiki/frontend/modules/canaquiz.md`):
 * - per address per minute: a class on one school network joins within seconds; 120 a minute is
 *   2 a second, far past any room scanning a QR code, and a script is stopped inside one minute.
 * - per address per game: a lecture hall behind one NAT is a few hundred players; 300 covers it.
 * - per game: 1 000, under the gateway's guest socket pool (2 000, `MAX_GUEST_CONNECTIONS`) so ONE
 *   game can never fill the pool alone, and above any event the school can hold.
 */
export const CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_MINUTE = 120;
export const CANAQUIZ_GUEST_JOINS_PER_ADDRESS_PER_GAME = 300;
export const CANAQUIZ_GUEST_JOINS_PER_GAME = 1_000;
export const CANAQUIZ_GUEST_JOIN_LIMITED = 'CANAQUIZ_GUEST_JOIN_LIMITED';
export const CANAQUIZ_MEMBERS_ONLY = 'CANAQUIZ_MEMBERS_ONLY';
export const CANAQUIZ_PSEUDONYM_REQUIRED = 'CANAQUIZ_PSEUDONYM_REQUIRED';
export const CANAQUIZ_JOINS_CLOSED = 'CANAQUIZ_JOINS_CLOSED';
export const CANAQUIZ_GUEST_TOKEN_INVALID = 'CANAQUIZ_GUEST_TOKEN_INVALID';

/** The "get ready" count before a timed question opens for answers; the question text shows meanwhile. */
export const CANAQUIZ_COUNTDOWN_MS = 3000;
/** A player the host removed cannot come back into the game, nor answer in it. */
export const CANAQUIZ_REMOVED = 'CANAQUIZ_REMOVED';
/** A guest's character was not a valid spec. */
export const CANAQUIZ_CHARACTER_INVALID = 'CANAQUIZ_CHARACTER_INVALID';
/** How many distinct typed spellings the host's reveal lists (the most given first). */
export const CANAQUIZ_TYPED_SPELLINGS_SHOWN = 12;

/** How many distinct words a word cloud's host view lists at most (the most given first). */
export const CANAQUIZ_CLOUD_WORDS_SHOWN = 40;

/** How many distinct open answers the host's screen lists at most (each can run to 250 characters). */
export const CANAQUIZ_OPEN_ANSWERS_SHOWN = 12;

/** The raw bound of an open answer on the wire, before invisible characters are dropped. */
export const CANAQUIZ_MAX_OPEN_INPUT_LENGTH = 1000;

/** How many pins a reveal lists at most (a pin is two numbers; a room of a thousand fits). */
export const CANAQUIZ_PINS_SHOWN = 1000;
/** A pin answer's coordinates are shares of the image, `[0, 1]`, and a pin counts as inside the circle up to this edge. */
export const CANAQUIZ_PIN_EDGE = 0.01;

/** Brainstorm: ideas a player sends (once), their length (code points), votes a player has, and the reward. */
export const CANAQUIZ_MAX_BRAINSTORM_IDEAS = 5;
export const CANAQUIZ_MAX_BRAINSTORM_IDEA_LENGTH = 100;
/** The raw bound of one idea on the wire, before invisible characters are dropped. */
export const CANAQUIZ_MAX_BRAINSTORM_IDEA_INPUT = 400;
export const CANAQUIZ_BRAINSTORM_VOTES = 3;
/** The groups that earn points (the most voted) and what each of their authors gets. */
export const CANAQUIZ_BRAINSTORM_TOP = 3;
export const CANAQUIZ_BRAINSTORM_REWARD = 1000;
/** Ideas shorter than this (after normalisation) are grouped only when identical: one typo is half a word. */
export const CANAQUIZ_BRAINSTORM_FUZZY_MIN_LENGTH = 5;
/** The host's group-step edit named an idea or a group that is not in this step. */
export const CANAQUIZ_IDEA_UNKNOWN = 'CANAQUIZ_IDEA_UNKNOWN';
