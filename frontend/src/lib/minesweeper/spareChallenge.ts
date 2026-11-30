/**
 * ONE SPARE RANKED CHALLENGE, HELD IN ADVANCE, SO A RANKED GAME STARTS OFFLINE.
 *
 * Owner, 2026-11-30: "tout ce qui peut se faire hors ligne doit pouvoir se faire hors ligne; tout ce
 * qui a besoin d'internet est mis en attente". A ranked game needs a server-issued seed, and the first
 * dig used to ask for one - so with no network it silently became an unranked game. Now the device
 * keeps ONE challenge fetched while online (on the game page mounting, and after each start), the
 * first dig takes it, and the win is submitted later from the durable queue (`pendingSubmits.ts`).
 *
 * The server's `startedAt` is the ISSUE time and the scored time is the claimed one, so a spare held
 * for days is as good as a fresh one; asking for the next challenge only LABELS the previous one
 * `expired`, which refuses nothing. With no spare and no network the start fails and the player is
 * TOLD (`minesweeper_start_failed`) - never a silent unranked game.
 *
 * Per account, in `localStorage` like every per-account record (`accountLocalKeys.ts`).
 */
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { startMinesweeperChallenge, type MinesweeperChallengeResponse } from './api';
import { LATEST_GENERATOR_VERSION } from './game';

/** Asks the server for a challenge; the real one is {@link startMinesweeperChallenge}. */
export type FetchChallenge = () => Promise<MinesweeperChallengeResponse>;

/** The prefetch in flight per account: a first dig waits for it rather than asking a second time. */
const inFlight = new Map<string, Promise<void>>();

function isChallenge(v: unknown): v is MinesweeperChallengeResponse {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return typeof c.challengeId === 'string' && typeof c.seed === 'string' && !!c.config;
}

function readSpare(userId: string): MinesweeperChallengeResponse | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ACCOUNT_KEY.minesweeperSpareChallenge(userId));
  } catch (e) {
    console.error(`[minesweeper] spare challenge unreadable: ${String(e)}`);
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isChallenge(parsed) ? parsed : null;
  } catch (e) {
    console.error(`[minesweeper] spare challenge corrupt, dropped: ${String(e)}`);
    return null;
  }
}

function writeSpare(userId: string, challenge: MinesweeperChallengeResponse | null): void {
  try {
    const key = ACCOUNT_KEY.minesweeperSpareChallenge(userId);
    if (challenge) localStorage.setItem(key, JSON.stringify(challenge));
    else localStorage.removeItem(key);
  } catch (e) {
    console.error(`[minesweeper] spare challenge not stored: ${String(e)}`);
  }
}

/** Removes the spare, THROWING when storage refuses: a spare that stays would be played twice. */
function removeSpare(userId: string): void {
  localStorage.removeItem(ACCOUNT_KEY.minesweeperSpareChallenge(userId));
}

/**
 * The spare, or null. One issued with an OLDER generator than this build makes is dropped: ranked is
 * open only to the latest generator, and a stale spare would put its player on an easier board.
 */
function usableSpare(userId: string): MinesweeperChallengeResponse | null {
  const spare = readSpare(userId);
  if (!spare) return null;
  if ((spare.generatorVersion ?? 1) < LATEST_GENERATOR_VERSION) {
    console.debug('[minesweeper] spare challenge dropped: older generator', spare.challengeId);
    writeSpare(userId, null);
    return null;
  }
  return spare;
}

/** Whether `userId` holds a usable spare. */
export function holdsSpareChallenge(userId: string): boolean {
  return usableSpare(userId) !== null;
}

/**
 * Fetches and keeps a spare when none is held. A failure is the expected end of an offline device and
 * is only logged: the first dig then fails visibly if it also finds no network.
 */
export function prefetchSpareChallenge(
  userId: string,
  fetchChallenge: FetchChallenge = startMinesweeperChallenge
): Promise<void> {
  const running = inFlight.get(userId);
  if (running) return running;
  if (usableSpare(userId)) return Promise.resolve();
  const run = (async () => {
    try {
      const challenge = await fetchChallenge();
      writeSpare(userId, challenge);
      console.debug('[minesweeper] spare challenge kept', challenge.challengeId);
    } catch (e) {
      console.debug('[minesweeper] no spare challenge fetched (offline or refused)', e);
    }
  })().finally(() => inFlight.delete(userId));
  inFlight.set(userId, run);
  return run;
}

/**
 * The challenge a ranked game starts on: the spare when one is held (taken, so it is played once),
 * otherwise a fresh one from the server. Throws what the fetch throws - the caller tells the player.
 */
export async function acquireChallenge(
  userId: string,
  fetchChallenge: FetchChallenge = startMinesweeperChallenge
): Promise<MinesweeperChallengeResponse> {
  await inFlight.get(userId);
  const spare = usableSpare(userId);
  if (spare) {
    // If this throws the spare is NOT used: one seed must be one game.
    removeSpare(userId);
    console.debug('[minesweeper] ranked game starts on the spare challenge', spare.challengeId);
    return spare;
  }
  return fetchChallenge();
}
