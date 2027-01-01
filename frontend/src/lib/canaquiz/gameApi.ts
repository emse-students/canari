import { apiFetch, type ApiFetchOptions } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { ApiRefusalError, refusalFromResponse } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import type { CanaquizCharacter } from './character';
import { parseGameState } from './gameWire';
import { CANAQUIZ_BAD_STATE } from './limits';
import type {
  AnswerBody,
  BrainstormState,
  GameMode,
  GameResults,
  GameState,
  GameStatus,
} from './gameTypes';

/** How a screen talks to a game: a signed-in member, or a guest holding the token `join` gave. */
export interface GameClient {
  state(gameId: string): Promise<GameState>;
  answer(gameId: string, questionIndex: number, answer: AnswerBody): Promise<void>;
}

/** What the launch screen sends. */
export interface GameOptions {
  mode: GameMode;
  guestsAllowed: boolean;
  pseudonyms: boolean;
}

/** What `createGame` answers: the game to open, its join code and its mode. */
export interface CreatedGame {
  gameId: string;
  code: string;
  mode: GameMode;
}

/** `join` answers the game to open, and for a guest the token that speaks for them. */
export interface JoinResult {
  gameId: string;
  playerId: string;
  token?: string;
}

function memberBase(): string {
  const origin = socialUrl();
  return origin ? `${origin}/api/canaquiz` : '/api/canaquiz';
}

/** Guests are same-origin web only (the public routes allow no cross-origin write). */
const GUEST_BASE = '/api/public/canaquiz';

async function memberJson<T>(
  path: string,
  init: ApiFetchOptions | undefined,
  fallback: string
): Promise<T> {
  const res = await apiFetch(`${memberBase()}/${path}`, init);
  if (!res.ok) throw await refusalFromResponse(res, fallback);
  return res.json();
}

/**
 * Opens a game of a quiz. The server answers the three facts of the new game, not a state: the host
 * screen reads the state itself (`memberClient.state`), so a create response is never parsed as one.
 */
export async function createGame(quizId: string, options: GameOptions): Promise<CreatedGame> {
  Log.d('CANAQUIZ', `opening a game of quiz ${quizId.slice(0, 8)} (${options.mode})`);
  return memberJson<CreatedGame>(
    `quizzes/${encodeURIComponent(quizId)}/games`,
    { method: 'POST', body: JSON.stringify(options) },
    'Opening a game failed'
  );
}

/**
 * Whether a game asks its members for a pseudonym (the host's switch), read BEFORE the join so the screen never
 * asks for a name the server would drop. The same brake as a join applies on the server (a wrong code is a failed guess).
 *
 * A SERVER THAT DOES NOT HAVE THE ROUTE YET (a store build newer than the server) answers a 404 with NO `code`, while
 * the typed "no such game" refusal carries one: the missing route is told apart by type, then the name is asked as
 * before and `join` decides. Any other refusal or a transport failure throws, as it always did.
 */
export async function joinAccess(code: string): Promise<{ pseudonyms: boolean }> {
  Log.d('CANAQUIZ', 'asking what joining a game requires');
  try {
    return await memberJson<{ pseudonyms: boolean }>(
      `games/access?code=${encodeURIComponent(code)}`,
      undefined,
      'Joining a game failed'
    );
  } catch (err) {
    if (err instanceof ApiRefusalError && err.status === 404 && err.code === null) {
      Log.w(
        'CANAQUIZ',
        'join: this server has no access route yet, asking for a pseudonym as before'
      );
      return { pseudonyms: true };
    }
    throw err;
  }
}

/** A member joins by code. */
export async function joinGame(code: string, pseudonym?: string): Promise<JoinResult> {
  Log.d('CANAQUIZ', 'joining a game as a member');
  return memberJson<JoinResult>(
    'games/join',
    { method: 'POST', body: JSON.stringify({ code, pseudonym }) },
    'Joining a game failed'
  );
}

/** A guest joins by code with a pseudonym, and gets the token that speaks for them. */
export async function joinGameAsGuest(
  code: string,
  pseudonym: string,
  character?: CanaquizCharacter
): Promise<JoinResult> {
  Log.d('CANAQUIZ', 'joining a game as a guest');
  const res = await fetch(`${GUEST_BASE}/games/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, pseudonym, character }),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Joining a game failed');
  return res.json();
}

/** The member's client of a game. */
export const memberClient: GameClient = {
  async state(gameId) {
    return parseGameState(
      await memberJson<unknown>(
        `games/${encodeURIComponent(gameId)}/state`,
        undefined,
        'Reading a game failed'
      )
    );
  },
  async answer(gameId, questionIndex, answer) {
    Log.d('CANAQUIZ', `member answers question ${questionIndex}`);
    await memberJson(
      `games/${encodeURIComponent(gameId)}/answer`,
      { method: 'POST', body: JSON.stringify({ questionIndex, answer }) },
      'Sending an answer failed'
    );
  },
};

/** The guest's client: the token rides as a bearer, never in a URL. */
export function guestClient(token: string): GameClient {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  return {
    async state(gameId) {
      const res = await fetch(`${GUEST_BASE}/games/${encodeURIComponent(gameId)}/state`, {
        headers,
      });
      if (!res.ok) throw await refusalFromResponse(res, 'Reading a game failed');
      return parseGameState(await res.json());
    },
    async answer(gameId, questionIndex, answer) {
      Log.d('CANAQUIZ', `guest answers question ${questionIndex}`);
      const res = await fetch(`${GUEST_BASE}/games/${encodeURIComponent(gameId)}/answer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ questionIndex, answer }),
      });
      if (!res.ok) throw await refusalFromResponse(res, 'Sending an answer failed');
    },
  };
}

/** Host controls. `next` carries `from`, the state the screen showed: a stale tap is a 409, not a skip. */
export async function startGame(gameId: string): Promise<void> {
  Log.d('CANAQUIZ', 'host starts the game');
  await memberJson(
    `games/${encodeURIComponent(gameId)}/start`,
    { method: 'POST' },
    'Starting failed'
  );
}

/**
 * The server refused a "move on" because the game is no longer in the state the host's screen showed
 * (a timer closed the question, or a second device moved it on, between the last refresh and the tap).
 * Not a failure of the command: the screen only needs to be refreshed. Classified here, at the throw,
 * from the refusal's typed code, never from its message.
 */
export class HostViewStaleError extends Error {
  constructor(
    /** The state the host's screen said the game was in. */
    readonly from: GameStatus
  ) {
    super(`The game moved on before the host's tap (screen showed ${from})`);
    this.name = 'HostViewStaleError';
  }
}

/** Host: moves the game on from `from` (the state the screen shows); a stale `from` throws {@link HostViewStaleError}. */
export async function nextGame(
  gameId: string,
  from: GameStatus,
  phase?: BrainstormState['phase']
): Promise<void> {
  Log.d('CANAQUIZ', `host moves on from ${from}${phase ? ` (${phase})` : ''}`);
  try {
    await memberJson(
      `games/${encodeURIComponent(gameId)}/next`,
      { method: 'POST', body: JSON.stringify(phase ? { from, phase } : { from }) },
      'Moving on failed'
    );
  } catch (err) {
    if (err instanceof ApiRefusalError && err.status === 409 && err.code === CANAQUIZ_BAD_STATE) {
      Log.i('CANAQUIZ', `host tap was stale (screen showed ${from}), the screen refreshes`);
      throw new HostViewStaleError(from);
    }
    throw err;
  }
}

export async function endGame(gameId: string): Promise<void> {
  Log.d('CANAQUIZ', 'host ends the game');
  await memberJson(`games/${encodeURIComponent(gameId)}/end`, { method: 'POST' }, 'Ending failed');
}

export async function setJoinsOpen(gameId: string, open: boolean): Promise<void> {
  Log.d('CANAQUIZ', `host ${open ? 'opens' : 'closes'} the joins`);
  await memberJson(
    `games/${encodeURIComponent(gameId)}/joins`,
    { method: 'POST', body: JSON.stringify({ open }) },
    'Changing the joins failed'
  );
}

/** The host removes a player from the game (the player sees the "removed" screen). */
export async function removePlayer(gameId: string, playerId: string): Promise<void> {
  Log.d('CANAQUIZ', `host removes player ${playerId.slice(0, 8)}`);
  await memberJson(
    `games/${encodeURIComponent(gameId)}/players/${encodeURIComponent(playerId)}`,
    { method: 'DELETE' },
    'Removing a player failed'
  );
}

/** The host hides (or shows again) a player's pseudonym: hidden, it reaches no other client. */
export async function setNameHidden(
  gameId: string,
  playerId: string,
  hidden: boolean
): Promise<void> {
  Log.d('CANAQUIZ', `host ${hidden ? 'hides' : 'shows'} player ${playerId.slice(0, 8)} name`);
  await memberJson(
    `games/${encodeURIComponent(gameId)}/players/${encodeURIComponent(playerId)}/name-hidden`,
    { method: 'POST', body: JSON.stringify({ hidden }) },
    'Hiding a name failed'
  );
}

/** The host, in a brainstorm's group step, moves an idea to a group (null: a group of its own) or hides it. */
export async function editIdea(
  gameId: string,
  ideaId: string,
  edit: { groupId?: number | null; hidden?: boolean }
): Promise<void> {
  Log.d('CANAQUIZ', `host edits idea ${ideaId.slice(0, 8)}`);
  await memberJson(
    `games/${encodeURIComponent(gameId)}/ideas/${encodeURIComponent(ideaId)}`,
    { method: 'POST', body: JSON.stringify(edit) },
    'Editing an idea failed'
  );
}

/** The host hides one typed spelling of a question: final, it is listed for no one afterwards. */
export async function hideTypedText(
  gameId: string,
  questionIndex: number,
  text: string
): Promise<void> {
  Log.d('CANAQUIZ', `host hides a typed answer of question ${questionIndex}`);
  await memberJson(
    `games/${encodeURIComponent(gameId)}/answers/hide-text`,
    { method: 'POST', body: JSON.stringify({ questionIndex, text }) },
    'Hiding an answer failed'
  );
}

/** The host reads the results of a finished game (a game still running answers 409). */
export async function getGameResults(gameId: string): Promise<GameResults> {
  Log.d('CANAQUIZ', 'host reads the results');
  return memberJson<GameResults>(
    `games/${encodeURIComponent(gameId)}/results`,
    undefined,
    'Reading the results failed'
  );
}
