import { currentUserId } from '$lib/stores/userState.svelte';
import type { LossSummary } from './lossSummary';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * The storage key of the CURRENT account's debts: a declaration is the account's own fact (its tutorial, its old way
 * in), so it must never be sent as another account after a re-login on the same device. NULL with no signed-in
 * account: there is no bucket to write to (a bucket nothing ever resends would be a debt owed forever).
 */
export function owedDeclaresKey(): string | null {
  const userId = currentUserId();
  return userId ? ACCOUNT_KEY.minesweeperOwedDeclares(userId) : null;
}

/**
 * THE DECLARATIONS THE SERVER HAS NOT ANSWERED YET (owner review, 2026-12-16). An event only this phone saw (the
 * training solved, the old way in, a loss cause) is declared once; sent while offline it would be lost for good. So it
 * is written HERE before it is sent, cleared only on the server's answer (`api.ts`), and sent again at the next natural
 * moment (the minesweeper opens, a ranked result is delivered) - no timer. The server is idempotent on a held id.
 *
 * Stored like the tutorial progress (`tutorial/progress.ts`): read synchronously, validated on read, and a value that is
 * not what we wrote is LOGGED AND IGNORED. The list is bounded: the oldest falls off, logged.
 */

/** One declaration still owed: the event, and the ranked challenge it happened in when it belongs to a game. */
export interface OwedDeclare {
  event: string;
  challengeId?: string;
  /** Epoch ms the challenge stops being able to start (its `expiresAt`): past it a never-started game is settled. */
  until?: number;
  /** The summary of a lost or left game: set only on a `loss_summary` entry, sent to its own route. */
  loss?: LossSummary;
}

/** The most a phone remembers: the loss causes and the summaries of a long offline session (a game owes up to three). */
export const MAX_OWED_DECLARES = 24;

const LOSS_KEYS = ['durationMs', 'cellsOpened', 'minesFound', 'flagsPlaced'] as const;

/** A stored summary is kept only when every figure is a finite, non-negative number. */
function readLoss(value: unknown): LossSummary | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const out: Partial<LossSummary> = {};
  for (const key of LOSS_KEYS) {
    const n = record[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
    out[key] = n;
  }
  return out as LossSummary;
}

const sameDeclare = (a: OwedDeclare, b: OwedDeclare) =>
  a.event === b.event && (a.challengeId ?? '') === (b.challengeId ?? '');

/** Reads the owed list; anything that is not a list of `{ event, challengeId? }` is dropped, logged. */
export function loadOwedDeclares(): OwedDeclare[] {
  if (typeof localStorage === 'undefined') return [];
  const key = owedDeclaresKey();
  if (key === null) return [];
  let raw: unknown;
  try {
    const text = localStorage.getItem(key);
    if (text === null) return [];
    raw = JSON.parse(text);
  } catch (err) {
    console.warn('[minesweeper] stored owed declarations unreadable, ignored', err);
    return [];
  }
  if (!Array.isArray(raw)) {
    console.warn('[minesweeper] stored owed declarations are not a list, ignored');
    return [];
  }
  const kept: OwedDeclare[] = [];
  for (const item of raw) {
    const entry = item as Record<string, unknown> | null;
    if (
      typeof entry !== 'object' ||
      entry === null ||
      typeof entry.event !== 'string' ||
      (entry.challengeId !== undefined && typeof entry.challengeId !== 'string') ||
      (entry.until !== undefined && typeof entry.until !== 'number')
    ) {
      console.warn('[minesweeper] dropped a malformed owed declaration');
      continue;
    }
    const owed: OwedDeclare = {
      event: entry.event,
      challengeId: entry.challengeId as string | undefined,
    };
    if (entry.until !== undefined) owed.until = entry.until as number;
    if (entry.loss !== undefined) {
      const loss = readLoss(entry.loss);
      if (loss === null) {
        console.warn('[minesweeper] dropped an owed loss summary with unreadable figures');
        continue;
      }
      owed.loss = loss;
    }
    kept.push(owed);
  }
  return kept;
}

function saveOwedDeclares(list: readonly OwedDeclare[]): void {
  if (typeof localStorage === 'undefined') return;
  const key = owedDeclaresKey();
  if (key === null) return;
  try {
    if (list.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(list));
  } catch (err) {
    console.warn('[minesweeper] could not store the owed declarations', err);
  }
}

/** Records a declaration as owed (once per event and challenge); the oldest falls off past the bound. */
export function oweDeclare(entry: OwedDeclare): void {
  if (owedDeclaresKey() === null) {
    console.warn('[minesweeper] no signed-in account, the declaration is dropped', {
      event: entry.event,
    });
    return;
  }
  const list = loadOwedDeclares();
  if (list.some((e) => sameDeclare(e, entry))) return;
  list.push(entry);
  while (list.length > MAX_OWED_DECLARES) {
    const dropped = list.shift();
    console.warn('[minesweeper] too many owed declarations, dropped the oldest', {
      event: dropped?.event,
    });
  }
  console.debug('[minesweeper] declaration owed', { event: entry.event });
  saveOwedDeclares(list);
}

/** The server answered this declaration: it is owed no more. */
export function settleDeclare(entry: OwedDeclare): void {
  const list = loadOwedDeclares();
  const rest = list.filter((e) => !sameDeclare(e, entry));
  if (rest.length === list.length) return;
  console.debug('[minesweeper] declaration settled', { event: entry.event });
  saveOwedDeclares(rest);
}
