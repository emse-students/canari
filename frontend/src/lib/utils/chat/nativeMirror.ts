import { invoke } from '@tauri-apps/api/core';
import { onAppScreenChange } from '$lib/utils/appForeground';
import { isMobileTauriRuntime } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';
import { serialFlush } from './serialFlush';

/**
 * The skeleton of a WebView-to-native name mirror (`groupNameMirror.ts`, `channelNameMirror.ts`):
 * one owed set at a time, tagged with the account its rows belong to, restated WHOLE, skipped when
 * unchanged, one write in flight, a failed or keyless write kept owed, hiding the app flushes, no
 * timer, and a sign-out that removes the account's copy and retires it until its next session.
 *
 * THE RETIRED RULE LIVES HERE ONCE: a batch of a retired account is never owed again (a write in
 * flight when the sign-out ran may fail or find no key afterwards), and a flush drops one it finds,
 * so a signed-out or deleted account's names are never written back.
 */

/** What a store command answers (Rust `*Stored`). */
type Stored = { outcome: 'stored'; held: number } | { outcome: 'noKey' } | { outcome: 'noReader' };

/** How one mirror names itself and its two Rust commands. */
export interface NativeMirrorConfig<P> {
  /** The `Log` tag, e.g. `GroupNameMirror`. */
  tag: string;
  /** The bracketed prefix of the warnings, e.g. `GROUP_NAME_MIRROR`. */
  prefix: string;
  /** The store command (`store_group_names`); it receives `userId` and the payload's fields. */
  storeCommand: string;
  /** The removal command (`forget_group_names`); it receives `userId`. */
  forgetCommand: string;
  /** What a held entry is called in the log line (`group name`). */
  noun: string;
  /** A stable text of the payload, to tell an unchanged set from a changed one. */
  signatureOf(payload: P): string;
}

/** The functions one mirror exposes. */
export interface NativeMirror<P> {
  /** Owes a write of `payload` under `account` and resolves once it is written or kept. */
  mirror(account: string, payload: P): Promise<void>;
  /** Writes the owed set, if any. */
  flush(): Promise<void>;
  /** Removes `userId`'s copy and retires the account until {@link NativeMirror.open}. */
  forget(userId: string): Promise<void>;
  /** Opens `account`'s mirror for a new session. */
  open(account: string): void;
}

/** Builds one mirror from its names and its payload's signature. */
export function createNativeMirror<P extends Record<string, unknown>>(
  cfg: NativeMirrorConfig<P>
): NativeMirror<P> {
  let owed: { owner: string; payload: P; signature: string } | null = null;
  let written: { owner: string; signature: string } | null = null;
  const retired = new Set<string>();
  let keyMissing = false;

  const ownerOf = (account: string | null | undefined): string | null => {
    const id = account?.trim().toLowerCase();
    return id && isMobileTauriRuntime() ? id : null;
  };

  /** Keeps `batch` owed for the next write, unless its account signed out meanwhile. */
  const reowe = (batch: NonNullable<typeof owed>): void => {
    if (retired.has(batch.owner)) {
      Log.d(cfg.tag, 'the account signed out - its failed write is dropped, not owed again');
      return;
    }
    // A newer set, noted while this one failed, wins.
    owed ??= batch;
  };

  async function writeOwed(): Promise<void> {
    const batch = owed;
    if (!batch) return;
    owed = null;
    if (retired.has(batch.owner)) {
      Log.d(cfg.tag, 'the account signed out - its owed set is dropped');
      return;
    }
    try {
      const answer = await invoke<Stored>(cfg.storeCommand, {
        userId: batch.owner,
        ...batch.payload,
      });
      if (answer.outcome === 'noKey') {
        // KEPT OWED, said on the transition only: Rust says the key's absence once too, and a line
        // per change is one its reader learns to skip.
        reowe(batch);
        if (!keyMissing) {
          keyMissing = true;
          console.warn(
            `[${cfg.prefix}] no native cache key - nothing written, the set stays owed until the key is readable`
          );
        }
        return;
      }
      if (keyMissing) {
        keyMissing = false;
        Log.i(cfg.tag, 'the native cache key is readable again - the set is written');
      }
      // A write that landed for an account retired meanwhile is NOT remembered as written: its
      // removal runs behind it through the same gate.
      if (!retired.has(batch.owner)) {
        written = { owner: batch.owner, signature: batch.signature };
      }
      Log.d(
        cfg.tag,
        answer.outcome === 'stored'
          ? `mirrored ${answer.held} ${cfg.noun}(s)`
          : 'no native reader here - nothing mirrored'
      );
    } catch (e) {
      reowe(batch);
      console.warn(
        `[${cfg.prefix}] store failed, the set stays owed for the next write: ${String(e).slice(0, 160)}`
      );
    }
  }

  const gate = serialFlush(() => owed !== null, writeOwed);

  const mirror = async (account: string, payload: P): Promise<void> => {
    const who = ownerOf(account);
    if (!who) return;
    if (retired.has(who)) {
      Log.d(cfg.tag, 'the account signed out - its copy is not written again');
      return;
    }
    const signature = cfg.signatureOf(payload);
    if (written?.owner === who && written.signature === signature) {
      owed = null;
      return;
    }
    owed = { owner: who, payload, signature };
    await gate.flush();
  };

  const forget = async (userId: string): Promise<void> => {
    const who = userId.trim().toLowerCase();
    if (!who || !isMobileTauriRuntime()) return;
    // RETIRED FIRST, synchronously: no write for this account is noted from here on.
    retired.add(who);
    if (owed?.owner === who) owed = null;
    if (written?.owner === who) written = null;
    // THE REMOVAL RUNS THROUGH THE WRITE GATE: a write in flight lands before it, and a write of a
    // next session (opened right after) queues behind it, never ahead.
    await gate.run(async () => {
      try {
        const removed = await invoke<boolean>(cfg.forgetCommand, { userId: who });
        Log.d(cfg.tag, `sign-out: native copy ${removed ? 'removed' : 'absent'}`);
      } catch (e) {
        console.error(
          `[${cfg.prefix}] the native copy of ${who.slice(0, 8)} was NOT removed: ${String(e)}`
        );
      }
    });
  };

  const open = (account: string): void => {
    const who = ownerOf(account);
    if (who) retired.delete(who);
  };

  // Hiding the app is the last chance before a killed app's pushes read the copy.
  onAppScreenChange((onScreen) => {
    if (!onScreen) void gate.flush();
  });

  return { mirror, flush: gate.flush, forget, open };
}
