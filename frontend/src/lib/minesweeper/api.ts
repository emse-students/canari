import type { DeviceClass, DominantPointer } from './playContext';
import type { PointerSignals } from './pointerSignals';
import { getLocale } from '$lib/paraglide/runtime';
import { apiFetch } from '$lib/utils/apiFetch';
import { socialUrl } from '$lib/utils/apiUrl';
import { withClientVersionHeader } from '$lib/utils/appVersion';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { LATEST_GENERATOR_VERSION, type GeneratorVersion, type MinesweeperConfig } from './game';
import { invalidateBoards } from './boardCache';
import { packMoves } from './movePacking';
import { loadOwedDeclares, oweDeclare, settleDeclare, type OwedDeclare } from './owedDeclares';
import { LOSS_SUMMARY_EVENT, type LossSummary } from './lossSummary';
import type { ReplaySource, TimedMove } from './replay';
import type { MinesweeperAchievementsView, UnlockedAchievement } from './achievements';

/** The language a secret achievement's text is sent in: it lives on the server only (`achievements.ts`). */
function languageHeader(): Record<string, string> {
  return { 'Accept-Language': getLocale() };
}

export interface MinesweeperChallengeResponse {
  challengeId: string;
  seed: string;
  config: MinesweeperConfig;
  startedAt: string;
  expiresAt: string;
  serverNow: string;
  /**
   * The mine-placement generator the server will replay this challenge with. Absent from a server
   * that predates versions, which replays with generator 1.
   */
  generatorVersion?: GeneratorVersion;
}

export interface MinesweeperSubmitResponse {
  accepted: boolean;
  durationMs: number;
  /** Raw server wall-clock (challenge create → submit arrival); for debugging. */
  serverDurationMs?: number;
  moveCount: number;
  personalBestMs: number;
  isPersonalBest: boolean;
  /** Rank after this submit (based on personal best). */
  rank: number;
  /** Rank before this submit; null on first verified score. */
  previousRank: number | null;
  /** How many places the player climbed (0 if unchanged / first / worse). */
  ranksGained: number;
  /** What this win unlocked (server-judged); absent from an older server. Announced on the end screen only. */
  achievements?: UnlockedAchievement[];
}

/** Standing used on profile badges and the /me endpoint. */
export interface MinesweeperStanding {
  personalBestMs: number | null;
  rank: number | null;
  moveCount?: number;
  verifiedAt?: string;
}

/** Why the server asks a moderator to read a score of the top (`minesweeper.review.ts`). */
export type ReviewReason =
  | 'unwitnessed'
  | 'low_odds'
  | 'repeated_rejections'
  | 'dom_tampered'
  | 'no_travel_time'
  | 'no_long_pauses'
  | 'fast_game_pace'
  | 'fast_median_gap'
  | 'narrow_rhythm'
  | 'no_flags_or_chords';

export interface LeaderboardEntry {
  /** The score row itself - what a global admin's "remove this score" names. */
  scoreId: string;
  rank: number;
  userId: string;
  displayName: string;
  durationMs: number;
  moveCount: number;
  verifiedAt: string;
  /** Sent to a global admin only: why this place is worth a read; empty when nothing stands out. */
  review?: ReviewReason[];
}

/** One page of the leaderboard: its entries and how many ranked players there are in all. */
export interface LeaderboardPage {
  entries: LeaderboardEntry[];
  total: number;
}

/** One of a player's wins, as the profile's chart draws it. */
interface MinesweeperRecentWin {
  scoreId: string;
  durationMs: number;
  moveCount: number;
  verifiedAt: string;
}

/**
 * The totals of a player's RANKED WINS (the server never receives the moves of a lost game). `countedWins` is how many
 * of the `wins` the three replay-derived figures cover: lower than `wins` until the player's own read has had every
 * older win's replay read, and the screen then says so.
 */
interface MinesweeperPlayerTotals {
  countedWins: number;
  wins: number;
  minesFound: number;
  cellsCleared: number;
  playTimeMs: number;
  flagsPlaced: number;
  guessesSurvived: number;
  winsWithoutFlag: number;
  /** Moves a second of the fastest win, null without a win. */
  fastestPace: number | null;
}

/** The records a profile shows to every member: the best run of wins and the best 3BV a second of one win. */
export interface MinesweeperPlayerRecords {
  bestStreak: number;
  bestBbbvPerSec: number | null;
}

/** What only the player sees (docs/wiki/frontend/modules/minesweeper-stats.md): bests, and the run in progress. */
export interface MinesweeperOwnFigures {
  currentStreak: number;
  medianBestMs: number | null;
  medianBestBbbvPerSec: number | null;
  cleanestWinPercent: number | null;
  bestLossClearedPercent: number | null;
}

/**
 * A player's RANKED profile, as `GET minesweeper/users/:userId/profile` answers it. What OTHERS see is what the player
 * achieved: `played` and `lost` are present ONLY when `self` is true (the server leaves the keys out
 * otherwise). `visible: false` is the whole answer for a player the caller may not see, whatever the reason.
 */
export type MinesweeperPlayerProfile =
  | { visible: false }
  | {
      visible: true;
      self: boolean;
      won: number;
      bestMs: number | null;
      rank: number | null;
      /** The duration of the first ranked win, null before one: the screen shows the gain since it. */
      firstMs: number | null;
      /** The best overall rank ever held, null before a win. */
      bestRank: number | null;
      /** The player's class year, null without one or without a win. */
      promo: number | null;
      /** Rank among that class's verified bests, null when `promo` is. */
      promoRank: number | null;
      /** Latest wins, newest first. */
      recent: MinesweeperRecentWin[];
      totals: MinesweeperPlayerTotals;
      /** The achievements any member may see (owner, 2026-12-26): records only, nothing of a defeat. */
      records: MinesweeperPlayerRecords;
      /** Only the player's own profile carries it: records and bests, never a running mean. */
      own?: MinesweeperOwnFigures;
      played?: number;
      lost?: number;
    };

/** The profile of a player that is visible: what the figures screen draws. */
export type VisibleMinesweeperProfile = Extract<MinesweeperPlayerProfile, { visible: true }>;

/** A user banned from the ranked game, as a global admin sees them. */
export interface MinesweeperBan {
  userId: string;
  displayName: string;
  reason: string | null;
  bannedBy: string;
  bannedAt: string;
}

/**
 * The server refused a ranked challenge to a user a global admin banned (403). Typed here, at the
 * throw, so the modal can SAY so instead of dropping the player into a casual game without a word -
 * a distinction carried in an error message is one call site's guess.
 */
export class MinesweeperBannedError extends Error {
  constructor() {
    super('banned from the ranked minesweeper');
    this.name = 'MinesweeperBannedError';
  }
}

/**
 * A `426` on starting a ranked game: this build cannot make the generator the ranking now needs
 * (`generator_update_required`). Typed at the throw, like the ban, so the modal can tell the player to
 * update instead of dropping them into an unranked game without a word.
 */
export class MinesweeperUpdateRequiredError extends Error {
  constructor() {
    super('this app version cannot play the ranked minesweeper');
    this.name = 'MinesweeperUpdateRequiredError';
  }
}

/** Base path for minesweeper API on social-service (same-origin via nginx when unset). */
function minesweeperBase(): string {
  const base = socialUrl();
  return base ? `${base}/api/minesweeper` : '/api/minesweeper';
}

/**
 * Starts a ranked seeded challenge (server clock begins). Names the newest generator this build can
 * produce; the server answers with the one it will replay with, which may be older. It also NAMES THIS
 * BUILD: the server judges a player's unstarted boards only for a build that reports first digs, and
 * tells that build by this header (an earlier one never sends it).
 */
export async function startMinesweeperChallenge(): Promise<MinesweeperChallengeResponse> {
  const res = await apiFetch(`${minesweeperBase()}/challenges`, {
    method: 'POST',
    headers: withClientVersionHeader(),
    body: JSON.stringify({ maxGeneratorVersion: LATEST_GENERATOR_VERSION }),
  });
  if (res.status === 403) throw new MinesweeperBannedError();
  if (res.status === 426) throw new MinesweeperUpdateRequiredError();
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to start challenge');
  }
  const challenge: MinesweeperChallengeResponse = await res.json();
  // A generator this build cannot make: playing it as another would be replayed on a different board.
  if (
    challenge.generatorVersion !== undefined &&
    challenge.generatorVersion > LATEST_GENERATOR_VERSION
  ) {
    throw new MinesweeperUpdateRequiredError();
  }
  return challenge;
}

/**
 * What goes with a win besides its log, each field absent from a build that did not measure it: whether something
 * drew on the board (`domAudit.ts`), and what the game was played with (`playContext.ts`). Context for a moderator,
 * never a reason the server refuses.
 */
export interface SubmitContext {
  domTampered?: boolean;
  pointerType?: DominantPointer;
  deviceClass?: DeviceClass;
  /** How the mouse moved (`pointerSignals.ts`), judged on the server in observe-only mode. */
  pointerSignals?: PointerSignals;
}

/**
 * Submits a timed move log for server-side replay verification. The last move's `t` is the game
 * length (`claimedDurationMs`): the server refuses a log that does not end where the game did.
 */
export async function submitMinesweeperChallenge(
  challengeId: string,
  moves: TimedMove[],
  claimedDurationMs: number,
  context: SubmitContext = {}
): Promise<MinesweeperSubmitResponse> {
  const { domTampered, pointerType, deviceClass, pointerSignals } = context;
  const res = await apiFetch(`${minesweeperBase()}/challenges/${challengeId}/submit`, {
    method: 'POST',
    headers: languageHeader(),
    body: JSON.stringify({
      // Packed (`movePacking.ts`): the JSON log was 20-40 KB and a filter in front of the service refused it.
      packedMoves: packMoves(moves),
      claimedDurationMs,
      ...(domTampered === undefined ? {} : { domTampered }),
      ...(pointerType === undefined ? {} : { pointerType }),
      ...(deviceClass === undefined ? {} : { deviceClass }),
      ...(pointerSignals === undefined ? {} : { pointerSignals }),
    }),
  });
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Submit failed');
  }
  // The win is declared: a kept ranking page would hide it on the next visit of the Games page.
  invalidateBoards('own win submitted');
  return res.json();
}

/**
 * Tells the server the player made the first dig of a challenge (idempotent; a submit implies it).
 * It keeps a played game out of the cleanup of unplayed spares and counts it in the stats.
 */
export async function reportMinesweeperChallengeStarted(challengeId: string): Promise<void> {
  const res = await apiFetch(`${minesweeperBase()}/challenges/${challengeId}/started`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to report the first dig');
  }
}

/** One promo that has a ranking, with how many ranked players it holds. */
export interface MinesweeperPromo {
  promo: number;
  players: number;
}

/** The promos that have a ranking (newest first) and the caller's own (null without a cursus). */
export interface MinesweeperPromos {
  promos: MinesweeperPromo[];
  mine: number | null;
}

/**
 * Fetches one page of the verified leaderboard (best time per user), `offset` places down. With
 * `promo` the board is that entry year's alone, ranks counted inside it: only an account with a
 * cursus appears there.
 */
export async function fetchMinesweeperLeaderboard(
  limit = 25,
  offset = 0,
  promo?: number
): Promise<LeaderboardPage> {
  const promoQuery = promo === undefined ? '' : `&promo=${promo}`;
  const res = await apiFetch(
    `${minesweeperBase()}/leaderboard?limit=${limit}&offset=${offset}${promoQuery}`
  );
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to load leaderboard');
  }
  const data = (await res.json()) as Partial<LeaderboardPage>;
  const entries = data.entries ?? [];
  return { entries, total: data.total ?? entries.length };
}

/** The promos that have a ranking, for the per-promo tab of the Games page. */
export async function fetchMinesweeperPromos(): Promise<MinesweeperPromos> {
  const res = await apiFetch(`${minesweeperBase()}/promos`);
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to load the promos');
  }
  const data = (await res.json()) as Partial<MinesweeperPromos>;
  return { promos: data.promos ?? [], mine: data.mine ?? null };
}

/** A player's ranked profile (the caller's own with `self`, defeats included; another member's without). */
export async function fetchMinesweeperPlayerProfile(
  userId: string
): Promise<MinesweeperPlayerProfile> {
  const res = await apiFetch(`${minesweeperBase()}/users/${encodeURIComponent(userId)}/profile`);
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to load minesweeper profile');
  }
  return res.json();
}

/** Caller's personal best + rank (nulls when never scored). */
export async function fetchMinesweeperMe(): Promise<MinesweeperStanding> {
  const res = await apiFetch(`${minesweeperBase()}/me`);
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to load minesweeper standing');
  }
  return res.json();
}

/**
 * The view as an OLDER server answers it: a rolling deploy can serve a client newer than the server, and a view without
 * the medals' fields (\`strip\`, \`chosen\`, \`masked\`, \`rarity\`) is the same view with no strip, nothing hidden and no figure.
 */
export function withMedalDefaults(
  view: Partial<MinesweeperAchievementsView>
): MinesweeperAchievementsView {
  return {
    earned: view.earned ?? [],
    lockedSecrets: view.lockedSecrets ?? 0,
    total: view.total ?? 0,
    strip: view.strip ?? [],
    chosen: view.chosen ?? false,
    masked: view.masked ?? [],
    rarity: view.rarity ?? {},
  };
}

/** The caller's own achievements: earned ones in full, a COUNT of the secret ones still locked. */
export async function fetchMyMinesweeperAchievements(): Promise<MinesweeperAchievementsView> {
  const res = await apiFetch(`${minesweeperBase()}/achievements`, { headers: languageHeader() });
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to load minesweeper achievements');
  return withMedalDefaults(await res.json());
}

/**
 * Saves the player's choice of medals: the five of the profile strip (null = the five rarest they hold) and the ones
 * hidden from the other members. Answers with the refreshed own view. Throws on a refusal (a medal not held).
 */
export async function saveMedalChoice(
  strip: string[] | null,
  masked: string[]
): Promise<MinesweeperAchievementsView> {
  Log.d(
    'minesweeper',
    `save medal choice strip=${strip?.length ?? 'default'} masked=${masked.length}`
  );
  const res = await apiFetch(`${minesweeperBase()}/achievements/choice`, {
    method: 'PUT',
    headers: languageHeader(),
    body: JSON.stringify({ strip, masked }),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to save the medal choice');
  return withMedalDefaults(await res.json());
}

/**
 * Reports the summary of a ranked game that was LOST or LEFT (owner, 2026-12-26), so the player's own totals count every
 * ranked game. DURABLE BEFORE SENT, like a declaration: owed until the server answers, sent again at the next natural
 * moment (`resendOwedDeclares`). BEST EFFORT: it never throws, and the game is never blocked on it.
 */
export async function reportMinesweeperLoss(
  challengeId: string,
  loss: LossSummary,
  until?: number
): Promise<void> {
  const entry: OwedDeclare = { event: LOSS_SUMMARY_EVENT, challengeId, loss };
  if (until !== undefined) entry.until = until;
  oweDeclare(entry);
  const { settled } = await postDeclare(entry);
  if (settled) settleDeclare(entry);
}

/** A fact the phone saw that the server cannot (it names the fact, never the achievement it settles). */
export type AchievementEvent =
  | 'tutorial_done'
  | 'legacy_entry'
  | 'cell_clicks_100'
  | 'mine_on_second_move'
  | 'one_safe_cell_loss'
  | 'loss_note';

/**
 * Reports an `AchievementEvent` (with the ranked challenge it happened in, when it belongs to a game). BEST EFFORT:
 * it never throws - a failure is logged and the fact is simply not credited, the game is never blocked on it.
 * Returns what it unlocked (none for a refusal).
 */
export async function declareMinesweeperAchievement(
  event: AchievementEvent,
  challengeId?: string,
  until?: number
): Promise<UnlockedAchievement[]> {
  const entry: OwedDeclare = { event, challengeId };
  if (until !== undefined) entry.until = until;
  // DURABLE BEFORE SENT: owed until the server answers, so an offline failure is sent again later.
  oweDeclare(entry);
  const { settled, unlocked } = await postDeclare(entry);
  if (settled) settleDeclare(entry);
  return unlocked;
}

/** The typed code the server puts on a refusal that a later retry can lift: the first-dig ping has not landed yet. */
const DECLARE_NOT_STARTED_CODE = 'challenge_not_started';

/**
 * True for an answer that ends the debt: a 2xx, or a 4xx that is a verdict (a retry would be refused the same). A
 * refusal carrying the typed `challenge_not_started` code is NOT a verdict: the declaration can overtake the fire-and-
 * forget ping that tells the server the game began. Classified by the code the server throws, never by its message.
 */
function declareSettled(status: number, code: string | null): boolean {
  if (status >= 200 && status < 300) return true;
  if (code === DECLARE_NOT_STARTED_CODE) return false;
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

/** The typed `code` of a refusal's JSON body, null when there is none or it cannot be read (logged by the caller's line). */
async function refusalCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.clone().json()) as { code?: unknown };
    return typeof body.code === 'string' ? body.code : null;
  } catch {
    console.debug('[minesweeper] a declaration refusal carried no readable code');
    return null;
  }
}

let resending = false;

/**
 * Sends again every declaration still owed (the minesweeper opened, a ranked result was delivered): idempotent on the
 * server, which answers at once for an id already held. Returns what they unlocked; never throws.
 */
export async function resendOwedDeclares(): Promise<UnlockedAchievement[]> {
  const owed = loadOwedDeclares();
  if (owed.length === 0 || resending) return [];
  resending = true;
  Log.d('minesweeper', `resending ${owed.length} owed declaration(s)`);
  const unlocked: UnlockedAchievement[] = [];
  try {
    for (const entry of owed) {
      const out = await postDeclare(entry);
      if (out.settled) settleDeclare(entry);
      unlocked.push(...out.unlocked);
    }
  } finally {
    resending = false;
  }
  return unlocked;
}

async function postDeclare(
  entry: OwedDeclare
): Promise<{ settled: boolean; unlocked: UnlockedAchievement[] }> {
  const { event, challengeId, loss } = entry;
  Log.d('minesweeper', `declare achievement event=${event} challenge=${challengeId ?? '-'}`);
  try {
    // A loss summary goes to its own route; every other event is a declaration.
    const res = await apiFetch(`${minesweeperBase()}/${loss ? 'losses' : 'achievements/declare'}`, {
      method: 'POST',
      headers: languageHeader(),
      body: JSON.stringify(loss ? { challengeId, ...loss } : { event, challengeId }),
    });
    if (!res.ok) {
      const code = await refusalCode(res);
      if (code === DECLARE_NOT_STARTED_CODE) {
        // THE ONE REFUSAL THAT IS EXPECTED: the first-dig ping may be late. It ends with the challenge's own date (a fact
        // the phone holds, no counter): past it the game can no longer start, so the debt is settled, not owed forever.
        const expired = entry.until !== undefined && Date.now() > entry.until;
        Log.d(
          'minesweeper',
          `declare achievement not started yet event=${event} settled=${expired} (challenge expired=${expired})`
        );
        return { settled: expired, unlocked: [] };
      }
      const settled = declareSettled(res.status, code);
      Log.w(
        'minesweeper',
        `declare achievement refused event=${event} status=${res.status} code=${code ?? '-'} settled=${settled}`
      );
      return { settled, unlocked: [] };
    }
    const body = (await res.json()) as { achievements?: UnlockedAchievement[] };
    return { settled: true, unlocked: body.achievements ?? [] };
  } catch (error) {
    Log.w('minesweeper', `declare achievement failed event=${event}, kept owed: ${String(error)}`);
    return { settled: false, unlocked: [] };
  }
}

/** Another player's achievements, as the server lets any member read them (earned only, never a loss). */
export async function fetchMinesweeperUserAchievements(
  userId: string
): Promise<MinesweeperAchievementsView> {
  const res = await apiFetch(
    `${minesweeperBase()}/users/${encodeURIComponent(userId)}/achievements`,
    { headers: languageHeader() }
  );
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to load minesweeper achievements');
  return withMedalDefaults(await res.json());
}

/** Standing for any user - used on public/own profile badges. */
export async function fetchMinesweeperUserStanding(userId: string): Promise<MinesweeperStanding> {
  const res = await apiFetch(`${minesweeperBase()}/users/${encodeURIComponent(userId)}`);
  if (!res.ok) {
    throw await refusalFromResponse(res, 'Failed to load minesweeper standing');
  }
  return res.json();
}

// ---- Moderation: global admins only - the server refuses anyone else with a 403 ----

/** Removes one verified score; the player keeps their others. */
export async function removeMinesweeperScore(scoreId: string): Promise<void> {
  const res = await apiFetch(`${minesweeperBase()}/scores/${encodeURIComponent(scoreId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to remove the score');
}

/** Bans a user from the ranked game. Their scores are hidden, not deleted. */
export async function banMinesweeperUser(userId: string, reason?: string): Promise<void> {
  const res = await apiFetch(`${minesweeperBase()}/bans`, {
    method: 'POST',
    body: JSON.stringify({ userId, ...(reason ? { reason } : {}) }),
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to ban the user');
}

/** Lifts a ban: the player's scores and rank come back as they were. */
export async function unbanMinesweeperUser(userId: string): Promise<void> {
  const res = await apiFetch(`${minesweeperBase()}/bans/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to lift the ban');
}

/** One won game as a moderator replays it: whose it was, the board's recipe and the timed moves. */
export interface MinesweeperReplayData extends ReplaySource {
  scoreId: string;
  userId: string;
  displayName: string;
  /** The server-scored time of the win. */
  durationMs: number;
  verifiedAt: string;
  /**
   * Sent to a global admin only: false when the server did not see the game begin (played offline or
   * reported late), null for a score that predates the mark. Absent for a member.
   */
  witnessed?: boolean | null;
}

/** The timed move log of one verified win (a global admin's replay; 404 when none was kept). */
export async function fetchMinesweeperReplay(scoreId: string): Promise<MinesweeperReplayData> {
  const res = await apiFetch(`${minesweeperBase()}/scores/${encodeURIComponent(scoreId)}/replay`);
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to load the replay');
  return res.json();
}

/** One feature of a game's rhythm, with where it stands among the others' games. */
export interface MinesweeperProfileMetric {
  key:
    | 'medianGapMs'
    | 'p95GapMs'
    | 'longShare'
    | 'fastShare'
    | 'peakRate'
    | 'travelRho'
    | 'gapTail';
  value: number | null;
  /** The 5th, 50th and 95th percentile of the OTHER players' games; null with none. */
  others: { p5: number; p50: number; p95: number } | null;
  /** The same for the same player's other games. */
  own: { p5: number; p50: number; p95: number } | null;
  /** The share of the other players' games strictly below this value (0..1); null when unknown. */
  rank: number | null;
}

/** A game's rhythm against the same player's others and everybody else's (a global admin's read). */
export interface MinesweeperProfile {
  scoreId: string;
  userId: string;
  displayName: string;
  durationMs: number;
  moveCount: number;
  tooShort: boolean;
  /** The shared edges of the histograms, in ms (one more than there are bins). */
  edges: number[];
  /** Shares of the gaps per bin, summing to 1; `own` and `others` are null with no such game. */
  game: number[];
  own: number[] | null;
  others: number[] | null;
  ownGames: number;
  otherGames: number;
  metrics: MinesweeperProfileMetric[];
  /** Kolmogorov-Smirnov distances (0 identical, 1 disjoint) of this game's gaps to each reference. */
  ks: { vsOwn: number | null; vsOthers: number | null };
  witnessed: boolean | null;
  honestOdds: number | null;
  /** What the game was played with (`playContext.ts`); null for a build that did not say. Context, never a mark. */
  pointerType: DominantPointer | null;
  deviceClass: DeviceClass | null;
  /** The account's wins over the ranked challenges it started (a win not yet sent counts as not won). */
  account: { started: number; won: number; winRate: number | null };
}

/** The rhythm of one game against the others (global admin only; 404 when no replay was kept). */
export async function fetchMinesweeperProfile(scoreId: string): Promise<MinesweeperProfile> {
  const res = await apiFetch(`${minesweeperBase()}/scores/${encodeURIComponent(scoreId)}/profile`);
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to load the profile');
  return res.json();
}

/** Everyone currently banned from the ranked game. */
export async function fetchMinesweeperBans(): Promise<MinesweeperBan[]> {
  const res = await apiFetch(`${minesweeperBase()}/bans`);
  if (!res.ok) throw await refusalFromResponse(res, 'Failed to load the bans');
  const data = (await res.json()) as { bans: MinesweeperBan[] };
  return data.bans ?? [];
}

/** Formats a duration for the HUD / leaderboard. */
export function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  const frac = Math.floor((ms % 1000) / 10);
  if (m > 0) return `${m}:${String(s).padStart(2, '0')}.${String(frac).padStart(2, '0')}`;
  return `${s}.${String(frac).padStart(2, '0')}s`;
}
