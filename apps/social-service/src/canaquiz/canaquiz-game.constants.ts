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
export const CANAQUIZ_MEMBERS_ONLY = 'CANAQUIZ_MEMBERS_ONLY';
export const CANAQUIZ_PSEUDONYM_REQUIRED = 'CANAQUIZ_PSEUDONYM_REQUIRED';
export const CANAQUIZ_JOINS_CLOSED = 'CANAQUIZ_JOINS_CLOSED';
export const CANAQUIZ_GUEST_TOKEN_INVALID = 'CANAQUIZ_GUEST_TOKEN_INVALID';
