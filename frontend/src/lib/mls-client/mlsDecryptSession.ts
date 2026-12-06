import type { IMlsService, MlsBatchProcessResult } from './IMlsService';

/**
 * A stateful decrypt session for one group's history catch-up.
 *
 * Pages are decrypted in ratchet order; the underlying MLS ratchet advances across the
 * whole session and is committed back to the live client exactly once by {@link finish}.
 * This lets the heavy work run off-thread (Web worker) while the live client is reloaded
 * a single time instead of once per page.
 *
 * Contract:
 * - {@link decryptPage} may reject if the backing engine fails irrecoverably (worker crash);
 *   the caller should stop feeding pages and still call {@link finish}.
 * - {@link finish} always releases resources (worker, mutex) and is safe to call once,
 *   whether the session succeeded or a page rejected.
 */
export interface MlsDecryptSession {
  /**
   * WHETHER {@link decryptPage} ADVANCES THE LIVE CLIENT'S RATCHET - `true` for the sequential
   * session (Tauri, the web fallback), `false` for the crypto-worker one, whose advance reaches the
   * live client only at {@link finish}. A page decrypted in place is a live decrypt for the rows
   * before ratchet order: the walk marks it owed (`IMlsService.oweRow`) and registers its buffered
   * rows with every checkpoint (`IMlsService.addRowBuffer`), so no export claims that advance before
   * its rows are stored (docs/wiki/frontend/modules/chat.md#rows-before-ratchet-the-walk-decrypting-in-place-2026-12-06).
   */
  readonly advancesLiveState: boolean;
  /** Decrypts one page of ciphertexts in order, returning a per-message outcome. */
  decryptPage(messageBytesList: Uint8Array[]): Promise<MlsBatchProcessResult[]>;
  /**
   * Commits accumulated ratchet state to the live client (if any) and releases resources.
   *
   * Resolves WHETHER the session's advance is the live client's now: `true` for a session that
   * decrypts in place (sequential) or decrypted nothing, `false` when a worker session's install was
   * refused or its finalize failed. The archive walk publishes its seen marks only on `true`
   * (`publishWalkMarks`): a mark for an advance the live client does not hold skips a frame nobody read.
   */
  finish(): Promise<boolean>;
}

/**
 * Sequential, in-place decrypt session backed by the live MLS client.
 *
 * Each page is decrypted by mutating the live client directly, so there is nothing to
 * commit on {@link MlsDecryptSession.finish}. Used by Tauri (native is fast enough) and as
 * the Web fallback when the crypto worker is unavailable - a single, unambiguous code path.
 */
export function createSequentialDecryptSession(
  service: Pick<IMlsService, 'processIncomingMessage' | 'processIncomingMessagesBatch'>,
  groupId: string
): MlsDecryptSession {
  return {
    advancesLiveState: true,
    async decryptPage(messageBytesList: Uint8Array[]): Promise<MlsBatchProcessResult[]> {
      if (messageBytesList.length === 0) return [];
      if (service.processIncomingMessagesBatch) {
        return service.processIncomingMessagesBatch(groupId, messageBytesList);
      }
      const results: MlsBatchProcessResult[] = [];
      for (const bytes of messageBytesList) {
        try {
          const decrypted = await service.processIncomingMessage(groupId, bytes);
          results.push(
            decrypted
              ? { ok: true, plaintext: decrypted.plaintext, author: decrypted.author }
              : { ok: true, plaintext: null }
          );
        } catch (e) {
          results.push({ ok: false, error: String(e) });
        }
      }
      return results;
    },
    async finish(): Promise<boolean> {
      // Live client already holds the advanced ratchet; nothing to commit.
      return true;
    },
  };
}
