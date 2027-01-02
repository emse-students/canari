import { startVisibleStopwatch } from '$lib/utils/visibleClock';
import { Log } from '$lib/utils/Log';
import {
  kindToParts,
  readingFromParts,
  type ConversationKindReading,
  type ConversationKindSpec,
} from '$lib/mls-client/conversationKind';
import type { MlsPageWorkers } from '$lib/mls-client/mlsInlineWorkers';
import type { MlsServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment';
import type { GraineSignatureEngine } from '$lib/crypto/graineV2';
import type { HistorySealEngine } from '$lib/crypto/historySeal';
import type { SkippedKeyPackage } from '$lib/mls-client/skippedKeyPackage';
import type { OwedWelcome, PendingSubmissionRead } from '$lib/mls-client/commitSubmission';
import type {
  DeviceEvent,
  DevicePin,
  KeyPackageVerdict,
  MembershipEvidence,
} from '$lib/mls-client/deviceTrust';
import { getClientAppVersion } from '$lib/utils/appVersion';
import { gatewaySocketUrl } from '$lib/mls-client/frameDelivery';
import { noteSuspensionFromCloseCode } from '$lib/stores/accountSuspension';
import { handlePresencePushFrame, isPresencePushFrame } from '$lib/stores/presencePush';
import type { GatewaySocketOpen } from '$lib/mls-client/gatewaySocketOpen';
import { createMlsCryptoWorkerSession } from '$lib/mls-client/mlsCryptoWorkerSession';
import { sealWebMlsState } from '$lib/mls-client/mlsEncryptWorkerSession';
import {
  MLS_STATE_SEAL_V2_WRITER_ENABLED,
  MlsStateUnreadableNowError,
} from '$lib/mls-client/mlsStateSeal';
import { wasmClientDecryptPage } from '$lib/mls-client/mlsBatchDecrypt';
import { assertVerifiedSender, type EnvelopeSender } from '$lib/mls-client/verifiedSender';
import type { AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import type { ForkFinding } from '$lib/mls-client/integrityFindings';
import { type MlsDecryptSession } from '$lib/mls-client/mlsDecryptSession';
import type {
  DecryptedApplication,
  GraineRunReading,
  MlsBatchProcessResult,
} from '$lib/mls-client/IMlsService';
import {
  parseExternalJoinStanding,
  type ExternalJoinStanding,
} from '$lib/mls-client/externalJoinStanding';
import type { AuthorVerdict } from '$lib/crypto/messageAuthorship';
import {
  loadAndInitWasm,
  migrateLegacyMlsStateBlob,
  wasmGraineSignatureEngine,
  wasmHistorySealEngine,
} from '$lib/mls-client/mlsWasmLoader';
import { detectRuntimeDeviceOs } from '$lib/mls-client/mlsPlatform';
import {
  SavedStateUnopenedError,
  recoveryOfStateLoadFailure,
  VaultOwnerUnprovenError,
  type MlsInitOptions,
} from '$lib/mls-client/IMlsService';
import {
  heldLastResortKeyPackage,
  KeyPackageRoundNotWrittenError,
  mintKeyPackages,
  type DatedKeyPackage,
} from '$lib/mls-client/keyPackages';
import { persistMlsStructuralCheckpoint } from '$lib/mls-client/mlsStatePersisterRegistry';
import type {
  MlsKeyPackageRequest,
  MlsKeyPackageResponse,
} from '$lib/mls-client/mlsWorkerProtocol';
import {
  isChannelEventFrame,
  isEphemeralFrame,
  isHeartbeatFrame,
} from '$lib/mls-client/channelEventTypes';
import type { StateLedgerChanges } from '$lib/mls-client/stateLedgers';
import { noteFrameKept } from '$lib/mls-client/keptKeyGroupFrames';
import { liveMlsFrameMessage } from '$lib/mls-client/liveFrame';
import {
  loadMlsState,
  saveMlsState,
  MlsCheckpointNotWrittenError,
  MlsStateWriteRefusedError,
  type MlsStateWriteLatch,
  toBase64,
  toHex,
  tagMlsSnapshot,
  adoptLoadedMlsState,
  carryLoadedMlsRecord,
  mlsStaleRefusalCause,
  propagateMlsSnapshotVersion,
} from '$lib/utils/hex';
import MlsKeyPackageWorker from '../workers/mlsKeyPackage.worker?worker';
import { BaseMlsService } from './BaseMlsService';
import { refusesCommitsHere } from '$lib/mls-client/stateAuthority';
import { isPageLeaving, onPageDeparture } from '$lib/utils/pageUnload';
import { beginBootSpan, endBootSpan } from '$lib/mls-client/bootBenchmark';
import { sanitizeForLog } from '$lib/utils/logSanitize';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { inPageDocument } from '$lib/utils/pageScope';

/**
 * Worker result for key package generation done off the main thread.
 * Buffers are transferred back to avoid an additional clone cost.
 */
interface WorkerKeyPackageResult {
  fallback: DatedKeyPackage;
  poolPackages: DatedKeyPackage[];
  state: Uint8Array;
}

/**
 * How many times a load reads a state WebCrypto refused before giving up for THIS start - a COUNT,
 * never a clock. Three, because an engine fault under memory pressure is transient and a tag that
 * fails is not: the first re-read separates most of the first kind, and a state that resists three
 * stays exactly as it is for the next start ({@link MlsStateUnreadableNowError}).
 */
export const MLS_STATE_UNREADABLE_NOW_READS = 3;

/** MLS service implementation for the browser (WASM via openmls). */
export class WebMlsService extends BaseMlsService {
  /** `save_state` runs synchronously in {@link writeCheckpoint}'s call: the export is taken there. */
  protected override readonly checkpointCapturesAtCall = true;
  private client: any;
  private ws: WebSocket | null = null;
  /** Consecutive pings sent without any incoming data frame from the server. */
  private missedHeartbeats = 0;
  /** Maximum consecutive pings without any server activity before we force-close. */
  private static readonly MAX_MISSED_HEARTBEATS = 3;
  /** Last persisted MLS state snapshot used as worker bootstrap input. */
  /** Dedicated worker for expensive key package generation. */
  private keyPackageWorker: Worker | null = null;
  /** Feature flag for workerized key package generation (enabled by default). */
  private readonly useKeyPackageWorker = import.meta.env.VITE_MLS_KEYPACKAGE_WORKER !== 'false';
  /** Feature flag for off-thread MLS decrypt during catch-up (enabled by default). */
  private readonly useCryptoWorker = import.meta.env.VITE_MLS_CRYPTO_WORKER !== 'false';
  /** Feature flag for off-thread Argon2 encrypt on MLS checkpoints (enabled by default). */
  private readonly useEncryptWorker = import.meta.env.VITE_MLS_ENCRYPT_WORKER !== 'false';

  /**
   * A SOCKET THE BROWSER TORE DOWN BECAUSE THE PAGE IS LEAVING IS NOT A CONNECTION THAT WAS LOST.
   *
   * The two are indistinguishable at `onclose`: both arrive as code 1006 with no reason, so the
   * handler warned and scheduled a reconnect for a document that no longer exists. The user's Firefox
   * export of 2026-09-16 settled that the close can land BEFORE `pagehide`, so the earliest fact is
   * the one read: `isPageLeaving()` (`utils/pageUnload.ts`, true from `beforeunload` until the page
   * proves it stayed), or a `pagehide` this document has had and no `pageshow` since ({@link pageHidden}:
   * the back/forward cache, or an engine with no `beforeunload`).
   *
   * BUT A `beforeunload` IS NOT A DEPARTURE (review of #4251): a prompt answered "Stay" or a `mailto:`
   * link leaves the page running. It used to hold a flag only a `pageshow` cleared, so a close in that
   * window - and every real network drop for the rest of the page's life - scheduled no reconnect. Now
   * a close while the page may be leaving is REMEMBERED here, and reconnected the moment the page
   * proves it stayed (`onPageDeparture`'s `stayed`) or is shown again ({@link reconnectAfterStaying}).
   */
  private closedWhileLeaving = false;
  /** A `pagehide` reached this document and no `pageshow` has followed it. */
  private pageHidden = false;
  /**
   * A reconnect was asked for since the last close - by {@link reconnectAfterStaying} or by the page
   * becoming visible - and no socket has opened since: the two proofs ask once between them.
   */
  private stayReconnectAsked = false;
  private _pageHideHandler: (() => void) | null = null;
  private _pageShowHandler: (() => void) | null = null;
  private _stopDepartureWatch: (() => void) | null = null;

  /**
   * @param pageWorkers How the three page workers (key packages, catch-up decrypt, checkpoint seal)
   *   are started. Omitted: dedicated workers, as always. The browser-wide MLS worker passes
   *   {@link inlinePageWorkers}, because a shared worker cannot nest a worker.
   */
  constructor(
    environment: MlsServiceEnvironment,
    private readonly pageWorkers?: MlsPageWorkers
  ) {
    super('web', environment);
  }

  /** Returns a singleton key package worker instance. */
  private getOrCreateKeyPackageWorker(): Worker {
    if (!this.keyPackageWorker) {
      this.keyPackageWorker = this.pageWorkers
        ? this.pageWorkers.keyPackage()
        : new MlsKeyPackageWorker();
    }
    return this.keyPackageWorker;
  }

  /**
   * Installs `candidate` as the live client only if it does not regress any group.
   *
   * The live MLS epoch is a hard, non-decreasing invariant per group across every
   * context (foreground WASM here, native background service elsewhere): a stale
   * snapshot must never clobber newer live state. A swap is refused if any group the
   * live client holds would either disappear or move to a lower epoch in `candidate`.
   * Returns true when the swap happened, false when the live client was kept.
   *
   * THIS IS HALF THE GUARD, AND ON ITS OWN IT IS THE ONE THAT MISSES. An epoch answers "is this
   * snapshot from an older epoch"; a send moves a GENERATION INSIDE one epoch and is invisible here.
   * The other half is {@link installUnlessOvertaken}, which every replacement seam must also pass.
   *
   * Native mirror: `MlsManager::reload_is_monotonic` (mls-core), applied by
   * `recharger_mls_au_resume` in `src-tauri` on foreground resume - paired there with the
   * unpersisted-send watermark in `TauriMlsService.reloadStateFromDisk`, which is the native half of
   * `installUnlessOvertaken`. Keep BOTH halves in sync, on BOTH platforms. [[C2]]
   */
  private swapClientMonotonic(candidate: any): boolean {
    const current = this.client;
    if (!current) {
      this.client = candidate;
      return true;
    }
    const liveGroups = [...(current.get_groups() as unknown as Iterable<string>)];
    for (const gid of liveGroups) {
      let liveEpoch: number;
      try {
        liveEpoch = current.get_epoch(gid) as number;
      } catch {
        continue;
      }
      let candEpoch: number | null;
      try {
        candEpoch = candidate.get_epoch(gid) as number;
      } catch {
        candEpoch = null;
      }
      if (candEpoch === null || candEpoch < liveEpoch) {
        console.warn(
          `[MLS] Reload refused: group ${gid.slice(0, 8)}… would regress (live epoch=${liveEpoch}, candidate=${candEpoch ?? 'absent'}) - keeping live state`
        );
        return false;
      }
    }
    // THE LEDGERS STAY THIS DOCUMENT'S (`mls-core/src/app_ledgers.rs`): the candidate holds them as
    // its snapshot did, and the live client may have taken newer ones since. Sound because the
    // candidate holds every live ratchet - this guard and `installUnlessOvertaken` both held.
    candidate.adopt_app_ledgers(current);
    this.client = candidate;
    return true;
  }

  /**
   * Rebuilds a candidate WASM client from a persisted snapshot and installs it only
   * if it does not regress any live group (see {@link swapClientMonotonic}).
   * Returns whether the live client was actually replaced.
   */
  private async reloadClientFromState(state: Uint8Array, deviceKeyB64: string): Promise<boolean> {
    // `state` is not optional here - a snapshot is what this method exists to reload.
    const candidate = await loadAndInitWasm(this.userId, this.deviceId, state, deviceKeyB64, true);
    return this.swapClientMonotonic(candidate);
  }

  /**
   * Installs a worker-derived state over the live client, UNLESS the live client moved meanwhile.
   *
   * EVERY off-thread path has the same shape - snapshot the client, work on the copy, install the
   * result - and every one of them is a window in which the live client can be mutated by something
   * that does not take the MLS lock. `sendMessage` is exactly that: it advances this device's own
   * send ratchet, and installing a state taken before it puts that ratchet BACK. The next frame then
   * re-issues a spent generation and the peer refuses it as `SecretReuseError`.
   *
   * `swapClientMonotonic` cannot answer this. It refuses a regression and measures one with the
   * EPOCH, which is evidence for "is this snapshot from an older epoch" and for nothing else - a
   * generation that moved inside one epoch is just as stale and completely invisible to it.
   *
   * Shared by the two callers rather than written twice, because the second one was found only by
   * looking for the first one's shape - and a rule that lives at one call site is a rule the next
   * off-thread worker will not inherit.
   */
  private async installUnlessOvertaken(
    what: string,
    mutationsAtSnapshot: number,
    install: () => Promise<boolean>
  ): Promise<boolean> {
    const mutated = this.liveMutations - mutationsAtSnapshot;
    if (mutated > 0) {
      console.warn(
        `[MLS] ${what} state DISCARDED: the live client was mutated ${mutated} time(s) since the snapshot - installing it would rewind this device's own send ratchet`
      );
      return false;
    }
    return install();
  }

  /** Plain-CBOR (no PIN) variant of {@link reloadClientFromState} for worker catch-up. */
  private async reloadClientFromPlainState(state: Uint8Array): Promise<boolean> {
    const candidate = await loadAndInitWasm(this.userId, this.deviceId, state, undefined, true);
    return this.swapClientMonotonic(candidate);
  }

  /**
   * Runs key package generation in a worker and resolves with generated artifacts.
   *
   * Guarantees:
   * - 30s timeout: the timer is cancelled as soon as the worker responds (no timer leak).
   * - Listener cleanup: `removeEventListener` is always called, whether we resolve,
   *   reject or timeout, thanks to the `settled` flag and `cleanup()`.
   * - Worker termination on timeout: the worker is terminated (`terminate()`) and the singleton
   *   set to null to prevent a late response from contaminating the next call.
   * - State buffer transfer: the `ArrayBuffer` is transferred (not copied) to avoid
   *   memory duplication on snapshots that may weigh several hundred KB.
   */
  private runWorkerKeyPackageGeneration(
    deviceKeyB64: string,
    needed: number,
    state?: Uint8Array
  ): Promise<WorkerKeyPackageResult> {
    return new Promise<WorkerKeyPackageResult>((resolve, reject) => {
      const worker = this.getOrCreateKeyPackageWorker();
      let settled = false;

      const cleanup = (): void => {
        clearTimeout(timeoutId);
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };

      const onMessage = (event: MessageEvent): void => {
        if (settled) return;
        // THE PROTOCOL TYPE, NOT A COPY OF IT. This assertion used to restate the payload inline,
        // which is a claim that compiles whether or not it is true - the same shape that hid the
        // `existing_last_resort_key_package` BigInt defect for a whole release. Importing it makes
        // the next divergence a compile error, and it is what caught the dates being dropped here.
        const msg = event.data as MlsKeyPackageResponse;
        if (!msg) return;
        if (msg.type === 'generateKeyPackage:ok') {
          settled = true;
          cleanup();
          resolve({
            fallback: {
              bytes: new Uint8Array(msg.payload.fallback),
              notAfterSecs: msg.payload.fallbackNotAfterSecs,
            },
            poolPackages: msg.payload.poolPackages.map((b, i) => ({
              bytes: new Uint8Array(b),
              notAfterSecs: msg.payload.poolNotAfterSecs[i],
            })),
            state: new Uint8Array(msg.payload.state),
          });
        } else if (msg.type === 'generateKeyPackage:error') {
          settled = true;
          cleanup();
          reject(new Error(msg.error));
        }
      };

      const onError = (event: ErrorEvent): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(event.error ?? new Error(event.message || 'worker error'));
      };

      // The timer is cancelled by cleanup() in onMessage/onError - no leak.
      const timeoutId = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        // Terminate the worker instance so a late response does not arrive on
        // a new listener registered by the next generateKeyPackage call.
        this.keyPackageWorker?.terminate();
        this.keyPackageWorker = null;
        reject(new Error('key package worker timeout after 15s'));
      }, 15_000);

      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);

      // Transfer the buffer (ownership move, no copy) to avoid doubling
      // memory on a snapshot that may weigh several hundred KB.
      const workerState = state ? state.slice() : undefined;
      const request: MlsKeyPackageRequest = {
        type: 'generateKeyPackage',
        payload: {
          userId: this.userId,
          deviceId: this.deviceId,
          deviceKeyB64,
          needed,
          state: workerState?.buffer,
          stateWasExpected: this.stateWasExpected,
        },
      };
      worker.postMessage(request, workerState ? [workerState.buffer] : []);
    });
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Closes the socket without throwing on already-closing WebViews. */
  private safeCloseWebSocket(ws: WebSocket, code = 1000, reason?: string): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.close(code, reason);
    } catch {
      try {
        ws.close();
      } catch (error) {
        Log.d('WebMls', 'closing the socket failed twice - it is already closing', error);
      }
    }
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        this.clearHeartbeat();
        this.disconnectCallback?.();
        return;
      }
      // Check if the server has sent anything since the last ping (JSON pong or data).
      // WS protocol Pong frames do not fire `onmessage` in browsers.
      this.missedHeartbeats += 1;
      if (this.missedHeartbeats > WebMlsService.MAX_MISSED_HEARTBEATS) {
        console.warn(
          `[WS] ${this.missedHeartbeats} pings without server response - closing zombie connection`
        );
        this.clearHeartbeat();
        this.safeCloseWebSocket(ws, 1001, 'heartbeat timeout');
        this.disconnectCallback?.();
        return;
      }
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        this.clearHeartbeat();
        this.disconnectCallback?.();
      }
    }, 8_000);
  }

  /** Call whenever a data frame is received to reset the heartbeat counter. */
  private resetHeartbeatCounter(): void {
    this.missedHeartbeats = 0;
  }

  isWsOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Opens a native browser WebSocket to the chat gateway under `open.deviceId`, wiring message/close
   * handlers and registering reconnect listeners once. Reached through `connect` only.
   *
   * NO AWAIT BEFORE THE SOCKET EXISTS: the caller fetched the token, so nothing can land between the
   * fence being read and `new WebSocket`. The deadline and the half-open socket are registered with
   * `open.onAbandon`, so a pause settles this open at once instead of leaving it to the deadline.
   */
  protected override async openGatewaySocket(open: GatewaySocketOpen): Promise<void> {
    const { deviceId, ticket } = open;
    this.clearHeartbeat();
    // Close existing socket before creating a new one
    if (this.ws) {
      try {
        this.ws.onclose = null;
        this.ws.onerror = null;
        this.ws.onmessage = null;
        this.ws.close();
      } catch (error) {
        Log.d('WebMls', 'closing the previous socket failed - it is replaced anyway', error);
      }
      this.ws = null;
    }

    // Register visibility/online listeners once - trigger reconnect when the
    // tab becomes visible or the network comes back after a gap.
    if (!this._visibilityHandler && typeof document !== 'undefined') {
      this._visibilityHandler = () => {
        // ONE ASK PER CLOSE (review of #4251): `visible` is also a proof the page stayed, so
        // `onPageDeparture`'s `stayed` may have asked already - a second ask is a "Reconnect request
        // dropped" line with nothing behind it.
        if (
          document.visibilityState === 'visible' &&
          (!this.ws || this.ws.readyState !== WebSocket.OPEN) &&
          !this.stayReconnectAsked
        ) {
          this.stayReconnectAsked = true;
          this.disconnectCallback?.();
        }
      };
      this._onlineHandler = () => {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          this.disconnectCallback?.();
        }
      };
      document.addEventListener('visibilitychange', this._visibilityHandler);
      window.addEventListener('online', this._onlineHandler);
    }

    // THE PAGE LEAVING AND THE NETWORK DROPPING ARRIVE AT `onclose` AS THE SAME EVENT, so the
    // discriminator is carried from where it is KNOWN - see {@link closedWhileLeaving}. `pageshow`
    // fires when a bfcache restore brings the same document back - at which point the socket is gone
    // for real and the reconnect is exactly what is wanted, so it is asked for here rather than left
    // to the next visibility change.
    if (!this._pageHideHandler && inPageDocument()) {
      this._pageHideHandler = () => {
        this.pageHidden = true;
      };
      this._pageShowHandler = () => {
        this.pageHidden = false;
        this.reconnectAfterStaying('page shown again', true);
      };
      window.addEventListener('pagehide', this._pageHideHandler);
      window.addEventListener('pageshow', this._pageShowHandler);
      this._stopDepartureWatch = onPageDeparture({
        stayed: () => this.reconnectAfterStaying('the page stayed after its beforeunload', false),
      });
    }

    // The single-use ticket carries the credential; with none the same-origin cookie does. The access
    // token is never put in the URL.
    const wsUrl = this.baseUrl.replace(/^https?:/, (match) =>
      match === 'https:' ? 'wss:' : 'ws:'
    );
    const { url: fullWsUrl, redacted: logUrl } = gatewaySocketUrl(
      wsUrl,
      deviceId,
      undefined,
      ticket
    );

    return new Promise((resolve, reject) => {
      console.log(`[WS] Opening connection → ${logUrl}`);
      const socket = new WebSocket(fullWsUrl);
      this.ws = socket;
      let resolved = false;

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          // ITS OWN socket: `this.ws` may already be a later one.
          socket.close();
          reject(new Error('WebSocket connection timeout after 15s'));
        }
      }, 15_000);
      open.onAbandon(() => {
        clearTimeout(timeout);
        resolved = true;
        socket.onopen = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.onmessage = null;
        // STILL CONNECTING, which `safeCloseWebSocket` deliberately leaves alone: closed directly.
        try {
          socket.close();
        } catch (e) {
          console.warn(`[WS] closing an abandoned connecting socket failed: ${String(e)}`);
        }
        if (this.ws === socket) this.ws = null;
      });

      socket.onopen = () => {
        clearTimeout(timeout);
        resolved = true;
        this.noteSocketOpened();
        this.stayReconnectAsked = false;
        this.startHeartbeat();
        console.log(`[WS] Connected to Chat Gateway - device=${sanitizeForLog(deviceId)}`);
        resolve();
      };
      socket.onerror = (event) => {
        clearTimeout(timeout);
        console.error('[WS] WebSocket error:', event);
        if (!resolved) {
          resolved = true;
          reject(
            new Error(
              `WebSocket connection failed to ${wsUrl}/api/ws (chat-gateway). Check that the gateway is running and reachable.`
            )
          );
        }
      };
      socket.onclose = (event) => {
        clearTimeout(timeout);
        if (!resolved) {
          resolved = true;
          reject(
            new Error(
              `WebSocket closed before opening. Code: ${event.code}, Reason: ${event.reason || 'Connection refused or network error'}`
            )
          );
        } else {
          this.clearHeartbeat();
          // A new close is a new need: the next proof that the page is here may ask for it.
          this.stayReconnectAsked = false;
          // THE GATEWAY SAYS WHY: 4403 is "this account was suspended while the socket was open".
          // The suspension path runs now, and no reconnect is dialled to be refused with a 403.
          if (noteSuspensionFromCloseCode(event.code)) {
            // The bare note carries no date and no reason: one authenticated read gets the typed 403
            // the overlay draws them from (the request seam notes it with its details).
            this.environment.accountSuspendedByGateway();
            return;
          }
          // A close while the page may be leaving is the browser tearing this document down -
          // or a drop the page will want back if it stays. Nothing to warn about now, and it is
          // REMEMBERED: the proof the page stayed reconnects it ({@link reconnectAfterStaying}), and a
          // real navigation takes the whole client with it. Returning here is what removes the two
          // opening lines of every reload's console.
          if (isPageLeaving() || this.pageHidden) {
            this.closedWhileLeaving = true;
            return;
          }
          console.warn(
            `[WS] Disconnected. Code: ${event.code}, Reason: ${event.reason || 'no reason'}`
          );
          this.disconnectCallback?.();
        }
      };
      socket.onmessage = async (event) => {
        // Any incoming frame proves the server is alive - reset heartbeat miss counter.
        this.resetHeartbeatCounter();
        try {
          // Gateway sends JSON text frames: { senderId, senderDeviceId, groupId, isWelcome, proto: base64(ciphertext) }
          const text: string =
            typeof event.data === 'string'
              ? event.data
              : event.data instanceof Blob
                ? await (event.data as Blob).text()
                : new TextDecoder().decode(event.data as ArrayBuffer);

          const msg = JSON.parse(text);
          const frameType = typeof msg.type === 'string' ? msg.type : '';
          if (isHeartbeatFrame(frameType)) return;
          // Presence push: applied at once, never held behind the MLS inbound gate. A closed
          // socket refuses the send, which is how the store learns to poll again.
          if (isPresencePushFrame(frameType)) {
            handlePresencePushFrame(msg, (frame) => {
              if (socket.readyState !== WebSocket.OPEN) return false;
              socket.send(frame);
              return true;
            });
            return;
          }
          await this.deliverFrame(msg, frameType);
        } catch (e) {
          console.error('[WS RCV] Failed to process WebSocket message:', e);
        }
      };
    });
  }

  /**
   * Hands ONE parsed gateway frame to the handler its type names.
   *
   * EXTRACTED FROM `onmessage` SO THAT A HELD FRAME AND A LIVE ONE TAKE LITERALLY THE SAME PATH.
   * The drain in {@link markInboundReady} replays frames that arrived before the MLS client did,
   * and a second copy of this routing is how the replayed ones would quietly stop matching the live
   * ones - a divergence nothing would report, because both halves would still compile and both
   * would still log.
   *
   * @param msg the parsed frame.
   * @param frameType `msg.type` when it is a string, `''` for a payload frame, which carries none.
   */
  protected override async routeFrame(msg: any, frameType: string): Promise<void> {
    // THE ONE FIELD EVERY FRAME HAS IS ITS TYPE, and this line used to print four that only a
    // PAYLOAD frame carries - so every control frame (a read receipt, a typing signal, a
    // channel event) announced itself as `senderId=undefined, isWelcome=undefined,
    // protoLen=undefined`. Measured on the local estate 2026-09-04: two of the thirty-six
    // lines of an ordinary two-client exchange, each reporting three `undefined`s about a
    // frame that was perfectly well formed. A reader who learns to skip that is a reader who
    // will skip the next real one, and one who does not learns nothing from three `undefined`s.
    // The payload fields are logged on the payload branch below, where they exist.
    // A typing signal or a read receipt decides nothing and arrives by the dozen (33 + 17 lines
    // in two hours of one web console, 2026-10-18), so they are not announced; every other frame
    // still is.
    if (!isEphemeralFrame(frameType)) {
      console.log(
        `[WS RCV] ${sanitizeForLog(frameType || 'payload')} frame for group ` +
          sanitizeForLog(String(msg.groupId ?? '-'))
      );
    }
    if (isChannelEventFrame(frameType)) {
      if (this.onChannelEvent) {
        this.onChannelEvent({ type: msg.type, data: msg.data });
      } else {
        console.warn(`[WS RCV] Received channel/post event but no onChannelEvent registered.`);
      }
      return;
    }
    if (msg.type === 'typing') {
      // Group/DM typing: normalise the flat gateway frame into the channel-event
      // shape so the shared handler updates the typing store uniformly.
      this.onChannelEvent?.({
        type: 'typing',
        data: { groupId: msg.groupId, userId: msg.userId, state: msg.state },
      });
      return;
    }
    if (msg.type === 'device_revoked') {
      // Its owner deleted this device. The denylist row is the durable half and would be
      // found at the next login anyway; this is what makes it immediate, so a device
      // declared lost stops holding a live session the moment it is disowned. Never
      // trusted blindly: the frame is addressed to this device by the gateway, and the
      // handler re-checks with the server before wiping anything.
      console.warn('[WS RCV] device_revoked - this device was deleted by its owner');
      this.deviceRevokedCallback?.();
      return;
    }
    if (msg.type === 'pin_reset_elsewhere') {
      // The account's PIN was reset from another device, which purged this device's footprint. The
      // session, if it is still unlocked on a PIN-derived key, re-seals its history under the new PIN
      // (owner, 2026-12-02). The frame is sent once: a device that misses it finds the reset on its
      // next reconnect or return to the screen (`pinResetElsewhereSuspected`).
      console.warn('[WS RCV] pin_reset_elsewhere - the account PIN was reset on another device');
      this.pinResetElsewhereCallback?.();
      return;
    }
    if (msg.type === 'call_ring') {
      // A group call rings in a group this device was just admitted to (server-held call state).
      this.routeCallRing(msg);
      return;
    }
    if (msg.type === 'call_ring_end') {
      // The relay says the room of a group call is empty: the ring shown here is over.
      this.routeCallRingEnd(msg);
      return;
    }
    if (msg.type === 'key_packages_low') {
      // A claim left this device's one-time pool below half (delivery service, 2026-12-03): top it
      // up now rather than at the next connection.
      this.routeKeyPackagesLow(msg);
      return;
    }
    if (msg.type === 'welcome_request') {
      const requesterUserId = (msg.requesterUserId as string) || '';
      const requesterDeviceId = (msg.requesterDeviceId as string) || '';
      const groupId = (msg.groupId as string) || '';
      console.log(
        `[WS RCV] welcome_request from ${sanitizeForLog(requesterUserId)}:${sanitizeForLog(requesterDeviceId)} for group ${sanitizeForLog(groupId)}`
      );
      this.welcomeRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msg.type === 'base_refresh_request') {
      const requesterUserId = (msg.requesterUserId as string) || '';
      const requesterDeviceId = (msg.requesterDeviceId as string) || '';
      const groupId = (msg.groupId as string) || '';
      console.log(
        `[WS RCV] base_refresh_request from ${sanitizeForLog(requesterUserId)}:${sanitizeForLog(requesterDeviceId)} for group ${sanitizeForLog(groupId)}`
      );
      this.baseRefreshRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msg.type === 'history_request') {
      const requesterUserId = (msg.requesterUserId as string) || '';
      const requesterDeviceId = (msg.requesterDeviceId as string) || '';
      const groupId = (msg.groupId as string) || '';
      console.log(
        `[WS RCV] history_request from ${sanitizeForLog(requesterUserId)}:${sanitizeForLog(requesterDeviceId)} for group ${sanitizeForLog(groupId)}`
      );
      this.historyRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msg.type === 'epoch_rejected') {
      console.warn(
        `[WS RCV] Epoch rejected for group ${sanitizeForLog(String(msg.groupId))} (server epoch: ${sanitizeForLog(String(msg.currentEpoch))})`
      );
      // Notify via channel event so connection.ts can trigger recovery
      if (this.onChannelEvent) {
        this.onChannelEvent({
          type: 'epoch_rejected',
          data: { groupId: msg.groupId, currentEpoch: msg.currentEpoch },
        });
      }
      return;
    }
    if (msg.proto && this.messageCallback) {
      const queued = liveMlsFrameMessage(msg);
      if (queued) {
        // The payload frame's own fields, where they are known to exist - the half of the
        // entry line above that only this branch can honestly print.
        console.log(
          `[WS RCV] payload: sender=${sanitizeForLog(queued.senderId)},` +
            ` welcome=${queued.isWelcome}, commit=${queued.isCommit},` +
            ` bytes=${queued.ciphertext.length}`
        );
        // Queue the message for sequential processing
        this.enqueueMessage(queued, 'live');
      }
    } else if (msg.proto && !this.messageCallback) {
      console.warn(
        `[WS RCV] a frame carried a proto but no messageCallback is registered - the frame is DROPPED`
      );
    } else if (frameType) {
      // A TYPED FRAME THAT REACHED NO BRANCH IS THE ONE FAILURE THIS LAYER CANNOT OTHERWISE
      // SHOW. The `workspace.*` family was published, forwarded and delivered here for months
      // and died on this line under a comment saying it was silently ignored; nothing anywhere
      // could have said so. It accuses now, and names the type, which is the whole diagnosis.
      console.warn(
        `[WS RCV] frame type "${sanitizeForLog(frameType)}" reached no handler - the server is sending ` +
          `something this client does not route (see channelEventTypes)`
      );
    }
  }

  /**
   * The page is still here: a socket that closed while it might have been leaving is reconnected,
   * once. `evenWithoutClose` (a `pageshow`) also reconnects a socket that is not open although no
   * close was heard - a restore from the back/forward cache may deliver none. A second proof before
   * the socket opens asks nothing again.
   */
  private reconnectAfterStaying(why: string, evenWithoutClose: boolean): void {
    const down = !this.ws || this.ws.readyState !== WebSocket.OPEN;
    const owed = this.closedWhileLeaving || (evenWithoutClose && down);
    this.closedWhileLeaving = false;
    if (!owed || !down || this.stayReconnectAsked) return;
    this.stayReconnectAsked = true;
    console.log(`[WS] ${why} - reconnecting the socket that closed meanwhile`);
    this.disconnectCallback?.();
  }

  /** Releases Web-specific resources: terminates the key package worker. */
  protected override destroyPlatformResources(): void {
    if (this.keyPackageWorker) {
      this.keyPackageWorker.terminate();
      this.keyPackageWorker = null;
    }
    if (this._pageHideHandler) {
      window.removeEventListener('pagehide', this._pageHideHandler);
      this._pageHideHandler = null;
    }
    this._stopDepartureWatch?.();
    this._stopDepartureWatch = null;
    if (this._pageShowHandler) {
      window.removeEventListener('pageshow', this._pageShowHandler);
      this._pageShowHandler = null;
    }
  }

  /** Sends a disconnect control frame over the browser WebSocket so the gateway removes the presence key immediately. */
  sendDisconnect(): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN && !this.departureAlreadySaid(ws)) {
      try {
        ws.send(JSON.stringify({ type: 'disconnect' }));
        // Recorded only once the browser took the frame: `send` is synchronous here, so a send that
        // threw leaves the socket free for the next sender to try.
        this.noteDepartureSaid(ws);
      } catch (error) {
        Log.d('WebMls', 'disconnect frame not sent - the socket is already closing', error);
      }
    }
  }

  /**
   * Sends `disconnect`, then closes the socket with its handlers detached first, so the close
   * reports no disconnection - see {@link IMlsService.pauseSocket}. Same shape as the teardown at
   * the top of `connect`.
   */
  protected override pausePlatformSocket(): void {
    this.clearHeartbeat();
    const ws = this.ws;
    if (!ws) return;
    this.sendDisconnect();
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    this.ws = null;
    try {
      ws.close();
    } catch (e) {
      console.warn(`[WS] pauseSocket: close failed: ${String(e)}`);
    }
    console.log('[WS] Paused - disconnect sent, socket released until the next foreground.');
  }

  /** Sends an ephemeral typing signal over the browser WebSocket for a DM/group. */
  sendTyping(groupId: string, isTyping: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(
          JSON.stringify({ type: 'typing', groupId, state: isTyping ? 'start' : 'stop' })
        );
      } catch (error) {
        Log.d('WebMls', 'typing frame not sent - non-critical', error);
      }
    }
  }

  /**
   * Initialises the WASM MLS client, short-circuiting if already initialised.
   * Delegates dedup and actual init to the base class / {@link _initImpl}.
   */
  override async init(
    userId: string,
    deviceKeyB64: string,
    state?: Uint8Array,
    opts?: MlsInitOptions
  ): Promise<void> {
    if (this.client) return;
    // `opts` MUST be forwarded: dropping it silences `noFreshStart`, and an undecryptable
    // saved state then takes the destructive fresh-start branch (new device id, old device
    // deleted server-side) instead of surfacing `SavedStateUnopenedError` for recovery.
    // TypeScript accepts an override that declares fewer parameters, so the loss is silent.
    return super.init(userId, deviceKeyB64, state, opts);
  }

  /** Implementation body for init(); resolves device ID from localStorage and calls `loadAndInitWasm`, handling credential-mismatch recovery. */
  protected async _initImpl(
    userId: string,
    deviceKeyB64: string,
    state?: Uint8Array,
    opts?: MlsInitOptions
  ): Promise<void> {
    this.userId = userId;
    this.delivery.userId = userId;
    this.freshStart = !state;

    // A KEY OF UNPROVEN OWNER WITH NO STATE TO OPEN PROVES NOTHING, and a fresh start would seal a
    // new state under it - another account's key, as far as anything here knows. The login refuses
    // this before calling init; it is restated here so the contract of `vaultOwnerUnproven` does not
    // depend on that caller.
    if (opts?.vaultOwnerUnproven && !state) {
      console.warn(
        '[VAULT] unlabelled vault key refused - no saved state to prove the account with'
      );
      throw new VaultOwnerUnprovenError('no_state');
    }

    // Per-user device ID - prevents two users in the same browser from sharing a
    // device ID, which would cause the delivery service to route the welcome message
    // to the wrong user. Idempotent: a no-op when login already resolved it before
    // the pin-check.
    await this.resolveDeviceId(userId);

    // A KEPT ID WITH A LOST STATE RE-ENROLS AS A NEW DEVICE (`reenrolLostState`): the rotation loads
    // and persists the fresh client itself, so nothing below has anything left to load.
    if (!state && (await this.reenrolLostState(deviceKeyB64, opts))) return;

    // Same span name as `TauriMlsService`, and for the reason written there: a browser report and
    // an Android report have to answer the same question with the same word to be comparable.
    beginBootSpan('mls-load-state');
    try {
      await this.loadStateWithKey(deviceKeyB64, state);
      endBootSpan('mls-load-state', { recovered: false });
    } catch (e) {
      endBootSpan('mls-load-state', { recovered: true });
      // A failed load is answered by WHAT IS KNOWN about the state (`recoveryOfStateLoadFailure`):
      // rotated away only when no PIN can open it, or when it may be a PIN rotated elsewhere and
      // the caller did not ask to pause; never for a cause that proves nothing about the bytes.
      // With no state there is nothing to blame, and the failure propagates as itself.
      let cause = this.classifyStateLoadFailure(e);

      // A KEY OF UNPROVEN OWNER IS REFUSED BEFORE ANY RECOVERY CAN RUN - same reasoning as
      // `TauriMlsService`: the legacy re-seal and the rotation below both write, and a key nobody has
      // shown to be this account's has no business sealing this account's state.
      if (opts?.vaultOwnerUnproven) {
        const refusal = cause === 'mismatch' ? 'mismatch' : 'unopenable';
        console.warn(
          `[VAULT] unlabelled vault key refused on the saved state (${cause}) - nothing rotated, nothing written; PIN gate next`
        );
        throw new VaultOwnerUnprovenError(refusal);
      }

      // Before treating an unopenable state as a PIN rotation, check whether it is simply older than
      // the v0.11.0 envelope change. Those snapshots were never rewritten (the MLS IndexedDB is
      // still at schema version 1), so on the first v0.11.x login they look exactly like a state
      // sealed with someone else's key - and the recovery offered for that cannot open them.
      if (cause === 'undecryptable' && state && opts?.legacyPin) {
        const migrated = await migrateLegacyMlsStateBlob(state, opts.legacyPin, deviceKeyB64);
        if (migrated) {
          console.log('[MLS] Pre-v0.11.0 snapshot re-sealed under the device key.');
          let opened = false;
          try {
            // The re-sealed bytes are the stored state's, read with its record: they carry it.
            carryLoadedMlsRecord(state, migrated);
            await this.loadStateWithKey(deviceKeyB64, migrated);
            opened = true;
          } catch (migrationError) {
            // Opening the envelope says nothing about WHOSE state it is. A snapshot from before
            // an interrupted fresh start names the previous device, so re-classify and let the
            // block below apply the right answer - out here, not from inside this catch, or the
            // mismatch escapes init and the user sees a raw crypto error instead of recovering.
            cause = this.classifyStateLoadFailure(migrationError);
            console.warn(
              `[MLS] Migrated snapshot rejected (${cause}):`,
              String(migrationError).slice(0, 200)
            );
          }
          if (opened) {
            // OUTSIDE THE LOAD'S CATCH: a refused write is not a load failure. Classified there, a
            // follower's or a stale refusal read as `unknown` and the login threw
            // `SavedStateUnopenedError` over a state that had opened.
            await this.persistResealedLegacyState();
            return;
          }
        }
      }

      // UNREADABLE RIGHT NOW IS NOT A STATE TO REPLACE, WITH OR WITHOUT `noFreshStart`: WebCrypto
      // refused it and nothing proved the bytes wrong (`MlsStateUnreadableNowError`), so the blob is
      // kept as it is and the next start reads it again. A rotation here was IRREVERSIBLE for a
      // state that was only ever in a browser short of memory.
      //
      // AND IT HAS NO EXIT IN CODE, DELIBERATELY: a browser that refuses the same bytes on every
      // start stays here on every start. The remedy is the user's and the message names it
      // (`auth_local_state_unreadable_now`: free memory and restart the browser; meanwhile use the
      // app or another browser, which are other devices; support before any reset). A silent repair
      // - installing the state `mls-core` opened, or rotating - is exactly what this branch refuses.
      // The persistent case is an OWED item, not a decided one (`docs/wiki/backlog.md`, "unreadable
      // right now on every start").
      if (cause === 'unreadable_now') {
        console.error(
          `[MLS] The saved state stayed unreadable after ${MLS_STATE_UNREADABLE_NOW_READS} reads - NOTHING rotated or written, the next start reads it again: ${String(e).slice(0, 240)}`
        );
        throw new SavedStateUnopenedError('unreadable_now', e);
      }

      // THE SAME ONE DECISION AS `TauriMlsService` (`recoveryOfStateLoadFailure`): `unknown` and an
      // empty keystore are never rotated away, whatever the caller passed. The browser keeps one
      // state per account, so it has no owner record to consult.
      const recovery = recoveryOfStateLoadFailure(
        cause,
        state != null,
        opts?.noFreshStart === true
      );
      if (recovery === 'pause') {
        throw new SavedStateUnopenedError(
          cause === 'rotated' || cause === 'undecryptable' ? cause : 'unknown',
          e
        );
      } else if (recovery === 'rotate') {
        if (cause === 'altered') {
          console.error(
            `[MLS] The saved state was ALTERED under the key its header names - no PIN opens it; rotating the device identity: ${String(e).slice(0, 200)}`
          );
        }
        await this.rotateDeviceIdentity(
          deviceKeyB64,
          cause === 'mismatch'
            ? 'credential mismatch - stale state'
            : `loaded state unusable (${cause}): ${String(e).slice(0, 200)}`,
          // The stored state the fresh client replaces: the guard lets it replace that one only.
          state
        );
      } else {
        // ONE LINE PER FAILURE: an `unknown` cause was already accused - at its boundary
        // (`mlsStateLoadErrorOf`) or, for an error no boundary built, by `classifyStateLoadFailure` -
        // and a second line here was the same failure logged twice.
        if (cause !== 'unknown') console.error('[MLS] WASM init failed:', e);
        throw e;
      }
    }
  }

  /**
   * WASM decrypt + client init for a given device key/state; throws on wrong key (no fresh-start).
   *
   * A state WebCrypto could not open RIGHT NOW ({@link MlsStateUnreadableNowError}: an engine fault,
   * not a verdict on the bytes) is re-read, up to {@link MLS_STATE_UNREADABLE_NOW_READS} reads in
   * all - a COUNT, never a clock. What still fails after them reaches the caller typed, and `init`
   * answers it without destroying anything.
   */
  protected async loadStateWithKey(deviceKeyB64: string, state?: Uint8Array): Promise<void> {
    for (let read = 1; ; read++) {
      try {
        this.client = await loadAndInitWasm(
          this.userId,
          this.deviceId,
          state,
          deviceKeyB64,
          this.stateWasExpected
        );
        // THE CLIENT NOW HOLDS THIS STATE, so its writes may replace the stored one it was read
        // with - and only that one (`adoptLoadedMlsState`, the version guard's compare-and-swap).
        if (state) adoptLoadedMlsState(this.userId, state);
        if (read > 1) {
          console.warn(
            `[MLS] state opened on read ${read} after WebCrypto refused it - an engine fault`
          );
        }
        return;
      } catch (e) {
        if (!(e instanceof MlsStateUnreadableNowError) || read >= MLS_STATE_UNREADABLE_NOW_READS) {
          throw e;
        }
        console.error(
          `[MLS] state unreadable right now (read ${read}/${MLS_STATE_UNREADABLE_NOW_READS}, ${e.blobBytes} B, ${e.errorName}, key ${e.keyPrepared ? 'derived' : 'NOT derived'}, mls-core: ${e.deterministicReader ?? 'not asked'}) - reading it again`
        );
      }
    }
  }

  /** WASM client wrapper - calls `this.client.create_group` to create a new local MLS group. */
  protected async createGroupImpl(groupId: string, kind?: ConversationKindSpec): Promise<void> {
    if (kind) this.client.create_group_of_kind(groupId, kindToParts(kind));
    else this.client.create_group(groupId);
  }

  /** WASM client wrapper - releases the held kind of a conversation that ended for good. */
  async releaseHeldKind(groupId: string): Promise<void> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot release ${groupId}'s held kind`);
    this.client.release_held_kind(groupId);
  }

  /** WASM client wrapper - the marker the group's signed context carries. */
  async getConversationKind(groupId: string): Promise<ConversationKindReading> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read ${groupId}'s conversation kind`);
    return readingFromParts(this.client.get_conversation_kind(groupId) as string[]);
  }

  /**
   * Logs what the `KeyPackage` label in the load-time composition line is made of.
   *
   * The composition line prints a COUNT, and a count names no remedy: expired debt, superseded
   * fallbacks and a revoked pool stack into one number and are reclaimed by three different
   * mechanisms. Until now the breakdown was native-only, so the one platform that produced the
   * measurement everybody reasons from - two production console exports on 2026-09-16, twelve
   * minutes apart on one profile, 933 -> 983 -> 1013 with nothing reclaimed - could say how many and
   * not which. The clock is passed rather than read because `mls-core` must not read one on wasm.
   *
   * NOT ON THE START-UP PATH, deliberately: this walks and deserialises every stored bundle, which
   * is a different cost from the composition pass, and a thousand of them is not something to put
   * in front of the connected badge. Called once MLS is ready, and never awaited by anything.
   *
   * Best-effort by design. A diagnostic that can break a session is worse than no diagnostic, so a
   * failure is reported and swallowed - the caller has nothing to decide on the result.
   */
  logKeyPackageCensus(): void {
    try {
      console.log(
        `[MLS] key package census - ${this.client.key_package_census(Date.now() / 1000)}`
      );
    } catch (e) {
      console.warn(`[MLS] key package census unavailable: ${String(e)}`);
    }
  }

  /** WASM client wrapper - serialises current MLS state as plain CBOR (no Argon2). */
  async saveStatePlain(writer = 'checkpoint'): Promise<Uint8Array> {
    // Tag at the synchronous snapshot moment: this is the freshness reference the write-if-newer
    // guard uses, and it must be captured before the async encryption can let anything interleave.
    return tagMlsSnapshot(this.client.save_state(undefined) as Uint8Array, writer);
  }

  /**
   * Seals a plain CBOR snapshot for storage: the framed v2 WebCrypto AES-GCM blob once
   * {@link MLS_STATE_SEAL_V2_WRITER_ENABLED} is on, the legacy WASM ChaCha20 blob (worker when
   * enabled, else main thread) until then. Both are read by `mls-core` on every platform.
   */
  async encryptState(plain: Uint8Array, deviceKeyB64: string): Promise<Uint8Array> {
    return sealWebMlsState(plain, deviceKeyB64, {
      v2: MLS_STATE_SEAL_V2_WRITER_ENABLED,
      useEncryptWorker: this.useEncryptWorker,
      workerFactory: this.pageWorkers?.encrypt,
    });
  }

  /**
   * Persists the pre-v0.11.0 state the login just re-sealed and loaded: leaving the legacy blob in
   * place would replay the migration on every launch. THROUGH THE CHECKPOINT, the one write path with
   * the latch and the version guard: the client holds the re-sealed state and adopted the stored
   * record, so its capture replaces exactly that state - an untagged write would be a new lineage
   * under its own feet.
   *
   * A FOLLOWER TAB WRITES NOTHING (`refusesCommitsHere`): its copy is read-only, and the leader
   * re-seals the stored state at its own login. A refusal of the write (another document wrote
   * since) propagates AS ITSELF, typed (`MlsStateWriteRefusedError`): the init fails over a state
   * that did open, never as a load failure.
   */
  private async persistResealedLegacyState(): Promise<void> {
    if (refusesCommitsHere()) {
      console.info(
        '[MLS] Pre-v0.11.0 snapshot re-sealed in memory only: this tab does not own the MLS state, and the leader re-seals the stored one'
      );
      return;
    }
    await this.persistCheckpoint();
  }

  /**
   * The rotation's fresh start ({@link BaseMlsService.rotateDeviceIdentity}): the fresh client is
   * installed IN PLACE OF the saved state that did not open, so it adopts the stored record those
   * bytes were read with (`adoptLoadedMlsState`). Its checkpoint then replaces that state, and only
   * that one: a state another document stored since still refuses it. With nothing replaced (a lost
   * state, a revocation over a live client) nothing new is adopted.
   */
  protected override async loadFreshStateReplacingUnopened(
    deviceKeyB64: string,
    replacing?: Uint8Array
  ): Promise<void> {
    await this.loadStateWithKey(deviceKeyB64, undefined);
    if (replacing) adoptLoadedMlsState(this.userId, replacing);
  }

  /**
   * Web keeps its snapshot in IndexedDB, so the encrypted bytes still have to be handed over.
   *
   * A CHECKPOINT THAT RESOLVES MEANS THIS STATE IS ON DISK (2026-10-21). It used to resolve on any
   * outcome of the version guard, so every waiter - the send ledger, the history marks,
   * `externalJoin` - declared durable a state the store did not hold. It resolves on `written`, and
   * on `superseded` (this document's own later capture is stored, a superset of this one), and
   * rejects typed on `stale`, where the stored state is not one this state descends from. Silent:
   * the guard has already said it in one line.
   *
   * And on `ended`: the latch is handed to the write and read IN ITS TRANSACTION, after this capture
   * and its off-thread seal - a refused rotation may have set it while this one was encrypting.
   *
   * EVERY OTHER FAILURE IS TYPED BY WHERE IT HAPPENED ({@link MlsCheckpointNotWrittenError}): the
   * export and seal, or the IndexedDB transaction, which stores all of it or none of it. A caller
   * deciding whether a commit's stage can be on disk reads that, never the text.
   */
  protected async writeCheckpoint(
    deviceKeyB64: string,
    latch: MlsStateWriteLatch,
    ledgers?: StateLedgerChanges
  ): Promise<void> {
    // A checkpoint a hidden tab ran took 27-116 s (owner web log 1.8.3): when one is partly hidden,
    // the line below says which of its two awaits held it.
    const watch = startVisibleStopwatch();
    const startedAt = performance.now();
    let sealed: Uint8Array;
    try {
      // IN THIS TURN, BEFORE THE EXPORT: `saveState` captures synchronously below, so the ledgers
      // and the ratchets they describe are one capture (`stateLedgers.ts`).
      if (ledgers) this.client.apply_app_ledgers(JSON.stringify(ledgers));
      sealed = await this.saveState(deviceKeyB64);
    } catch (e) {
      throw new MlsCheckpointNotWrittenError('export', e);
    }
    const sealedAt = performance.now();
    let outcome: Awaited<ReturnType<typeof saveMlsState>>;
    try {
      outcome = await saveMlsState(this.userId, sealed, latch);
      const hiddenMs = watch.hiddenMs();
      if (hiddenMs > 0) {
        console.info(
          `[MLS] checkpoint ran partly hidden (${Math.round(hiddenMs)} ms): export and seal ${Math.round(sealedAt - startedAt)} ms, IndexedDB transaction ${Math.round(performance.now() - sealedAt)} ms`
        );
      }
    } catch (e) {
      // The transaction failed, so nothing was stored: an accusation, not a retry's footnote.
      console.error('[MLS] the MLS checkpoint transaction failed - nothing was stored:', e);
      throw new MlsCheckpointNotWrittenError('store', e);
    }
    // Classified at the throw: a stale refusal carries who stored the state that refused it.
    if (outcome === 'stale')
      throw new MlsStateWriteRefusedError('stale', mlsStaleRefusalCause(this.userId));
    if (outcome === 'ended' || outcome === 'follower-tab')
      throw new MlsStateWriteRefusedError(outcome);
  }

  /** The ledgers the opened WASM state carries (`mls-core/src/app_ledgers.rs`). */
  protected async readStateLedgers(): Promise<Record<string, string>> {
    return JSON.parse(this.client.app_ledgers() as string) as Record<string, string>;
  }

  /** WASM client wrapper - burns `count` send generations, discarding every frame it produces. */
  protected async skipSendGenerations(groupId: string, count: number): Promise<number> {
    return this.client.skip_send_generations(groupId, count) as number;
  }

  /** Plain CBOR on main thread, then Argon2+ChaCha off-thread when the encrypt worker is enabled. */
  async saveState(deviceKeyB64: string): Promise<Uint8Array> {
    const plain = await this.saveStatePlain();
    const encrypted = await this.encryptState(plain, deviceKeyB64);
    // Carry the plain snapshot's version onto the encrypted bytes so the off-thread Argon2 step
    // cannot reorder the write relative to a concurrent, fresher save.
    propagateMlsSnapshotVersion(plain, encrypted);
    return encrypted;
  }

  /**
   * Re-encrypts the in-memory MLS state with the new device key and writes it to storage.
   * The in-memory client state is unchanged; only the persisted blob is re-encrypted.
   *
   * THE WRITE MUST LAND. The version guard drops a capture not newer than the stored one - a
   * follower tab's client, loaded from an older snapshot than the leader last wrote, always is - and
   * a dropped re-seal leaves the stored state under the OLD key. That is a typed failure
   * ({@link MlsStateWriteRefusedError}), which ends the session into the recovery, never a "done".
   */
  protected async changeDeviceKeyImpl(
    newDeviceKeyB64: string,
    latch: MlsStateWriteLatch,
    ledgers?: StateLedgerChanges
  ): Promise<void> {
    // IN THIS TURN, BEFORE THE EXPORT, as `writeCheckpoint` does: the re-sealed state carries the
    // ledgers beside the ratchets they describe (`stateLedgers.ts`).
    if (ledgers) this.client.apply_app_ledgers(JSON.stringify(ledgers));
    const newState = await this.saveState(newDeviceKeyB64);
    const outcome = await saveMlsState(this.userId, newState, latch);
    if (outcome !== 'written') {
      // An ENDED document was announced ONCE, by the refused rotation's own line; repeating it per
      // refused write is the noise the latch exists to end.
      if (outcome !== 'ended') {
        console.error(
          `[MLS] Device key change: the re-sealed state was NOT written (${outcome}) - the stored ` +
            'state stays under the old key.'
        );
      }
      throw new MlsStateWriteRefusedError(outcome);
    }
    console.log('[MLS] Device key changed - state re-encrypted and persisted.');
  }

  /** WASM client wrapper - mints the fallback + pool via {@link mintKeyPackages}, replenishes the OTKP pool to 50, saves state, then publishes to the delivery service. */
  protected async generateKeyPackageImpl(deviceKeyB64: string): Promise<DatedKeyPackage> {
    // On fresh start (no saved WASM state), old OTKPs on the server belong to
    // a previous session whose private keys are gone. Purge them so inviting
    // devices don't consume stale prekeys that would cause NoMatchingKeyPackage.
    if (this.freshStart) {
      this.freshStart = false;
      // THE RETURN IS DELIBERATELY UNUSED HERE, and only here. `freshStart` means the manager was
      // built with no state at all, so the keystore holds no private bundle for anything the
      // server is about to delete - there is nothing to reclaim, and calling `forgetPurgedPrekeys`
      // would log a "reclaimed 0/50" line whose only content is that this branch cannot apply.
      // The purge itself still matters: those published prekeys have no private half anywhere, and
      // a peer consuming one is the `NoMatchingKeyPackage` loop.
      await this.delivery.deleteAllOneTimePrekeys();
    }

    // Replenish the one-time prekey pool up to 50 on each connection.
    //
    // A BUNDLE IS 1 936 BYTES, NOT THE ~400 THIS COMMENT CLAIMED UNTIL 2026-09-06 - measured by
    // `mls-core/tests/state_weight.rs`, where 200 of them are 60% of a state that also holds 41
    // groups. The figure mattered: it is the arithmetic the pool size of 50 was chosen against, and
    // being wrong by five times is what made "hundreds of unused bundles" sound affordable. A
    // device through the 2026-09 healing campaign reached a 19 548 753-byte `mls.bin` that took
    // 17 s to checkpoint and 22 s to unlock behind the PIN.
    //
    // The pool size is NOT the leak and lowering it is not the fix - `republishKeyMaterial` purges
    // the server and mints a fresh 50 once per 30 s during a `NoMatchingKeyPackage` storm, and each
    // of those rounds orphans the previous 50 locally for ever. What bounds it is
    // `MlsManager::prune_expired_key_packages`, which runs once per load in `load_or_create` and so
    // covers this path, the web one and the background FCM one alike.
    const { needed, counted } = await this.oneTimePackagesNeeded();

    // A ROUND THAT MINTS NOTHING OWES THE DISK NOTHING, AND THAT IS THE ORDINARY ROUND.
    //
    // Everything below this point exists to get new private bundles onto disk before their public
    // halves are published. When the pool is already full AND the held last-resort is still valid,
    // there are no new bundles: `mintKeyPackages` would return the package this keystore already
    // contains and an empty pool, and the state after would be byte-identical to the state before.
    //
    // Measured on production on 2026-09-16, an ordinary boot: `[MLS Worker] generateKeyPackage
    // start needed=0`, and around it a `save_state` of 7 539 303 B, a worker that ran
    // `load_or_create` over the whole 7 539 305 B state, a `reloadClientFromState` that decrypted
    // it a second time on the main thread, and three encrypted checkpoints - 153 ms + 65 ms +
    // 63 ms - to publish bytes the server already held. Two full decrypts and two full encrypts of
    // a 7.5 MB state, on the boot path, for no change at all.
    //
    // THE DISCRIMINATOR IS THIS ROUND'S OWN ACTION, not a dirty bit. `StateSnapshotCache.dirty`
    // answers "must the CBOR be rebuilt", and `load_or_create` leaves it true on a state that
    // exactly matches the disk - it is evidence for a different question, and reusing it here
    // would skip writes that are genuinely owed. "Did I mint" is answered by the two lines above
    // and by nothing else.
    //
    // The package republished here was minted by an EARLIER round, which persisted it. Two things
    // make that true (reviews of #4461): a round whose checkpoint failed takes back what it minted
    // (`takeBackUnwrittenMint`), and a round whose mint is still WRITING is waited for here
    // (`mintWriteInFlight`) - an abandoned round can still be running beside this one, and its
    // last-resort is in the live client from its mint on, seconds before its checkpoint lands.
    // Publishing a held package therefore cannot outrun its own private half.
    // A LOOP, NOT ONE WAIT (re-review of #4461): two rounds waiting on the same write both wake, the
    // first mints and sets its own write in flight, and the second must wait for THAT one too.
    while (this.mintWriteInFlight) {
      console.log('[MLS] key package round waits for the write of a mint still in flight');
      await this.mintWriteInFlight;
    }
    const heldBefore = heldLastResortKeyPackage(this.client);
    const alreadyHeld = needed === 0 ? heldBefore : undefined;
    if (alreadyHeld) {
      console.log(
        counted
          ? '[MLS] key package round: pool full and last-resort valid - nothing to mint'
          : '[MLS] key package round: no count, last-resort valid - only the fallback is republished'
      );
      await this.publishKeyPackage(alreadyHeld);
      return alreadyHeld;
    }

    let fallback: DatedKeyPackage;
    let poolPackages: DatedKeyPackage[] = [];
    // From the mint until its checkpoint settled, what it minted is in the live client and not on
    // disk: a round asked meanwhile waits for this before it reads a held last-resort.
    let writeSettled!: () => void;
    const writing = new Promise<void>((resolve) => (writeSettled = resolve));
    this.mintWriteInFlight = writing;
    try {
      // A MINT THAT THREW HALFWAY (the last-resort minted, the pool refused) TAKES BACK what it left:
      // nothing it minted is written or published, and a last-resort left in the client would be
      // republished by the next round as if a checkpoint held it.
      try {
        if (this.useKeyPackageWorker && typeof Worker !== 'undefined') {
          // The worker generates KeyPackages off-thread, but its result contains private keys
          // from a snapshot that may be stale if WebSocket messages were processed in parallel.
          // The MLS lock is held for the worker's whole life, which serialises this against the drain
          // and against a catch-up - and NOT against a send, which never takes that lock. So the swap
          // is guarded by `installUnlessOvertaken` as well: this window is the longest in the codebase
          // (a 30 s worker timeout), and the claim that the lock alone made it safe was the same claim
          // the catch-up path made, for the same reason, wrongly.
          //
          // Guarded rather than ORDERED, unlike the catch-up: making every send wait for key-package
          // generation would stall sending for up to 30 s on each connection, which is a worse defect
          // than the one being fixed. Refusing the swap costs nothing here - the `!swapped` branch
          // below already regenerates on the live client, because a refused snapshot's key packages
          // hold private keys the live client does not have.
          const workerGenResult = await this.messageScheduler.runUnderMlsLock(async () => {
            try {
              console.log('[MLS] generateKeyPackage via worker (under mlsLock)');
              const mutationsAtSnapshot = this.liveMutations;
              // NOT TAGGED, BECAUSE NOTHING DERIVED FROM IT IS EVER WRITTEN. These bytes exist to give
              // the worker something to generate against; the state that comes back is installed into
              // the live client and the checkpoint below captures THAT. A version number here would
              // number a snapshot no writer will ever present, and advancing the monotonic counter
              // without a write dates the next real checkpoint against a write that never happened.
              const snapshot = (this.client.save_state(deviceKeyB64) as Uint8Array).slice();
              const workerResult = await this.runWorkerKeyPackageGeneration(
                deviceKeyB64,
                needed,
                snapshot
              );
              const swapped = await this.installUnlessOvertaken(
                'key package worker',
                mutationsAtSnapshot,
                () => this.reloadClientFromState(workerResult.state, deviceKeyB64)
              );
              if (!swapped) {
                // The worker snapshot became stale (a mutation advanced the live client while it
                // ran): its key packages belong to a state we refused, so their private keys are
                // not in the live client. Regenerate on the authoritative live client rather than
                // publish orphaned prekeys (which would later cause NoMatchingKeyPackage).
                console.warn(
                  '[MLS] key package worker snapshot stale - regenerating on live client'
                );
                return mintKeyPackages(this.client, needed);
              }
              return { fallback: workerResult.fallback, poolPackages: workerResult.poolPackages };
            } catch (e) {
              console.warn('[MLS] key package worker failed, fallback to main thread path:', e);
              return mintKeyPackages(this.client, needed);
            }
          });
          fallback = workerGenResult.fallback;
          poolPackages = workerGenResult.poolPackages;
        } else {
          // Always generate a fresh static fallback KP for this device.
          ({ fallback, poolPackages } = mintKeyPackages(this.client, needed));
        }
      } catch (e) {
        this.takeBackUnwrittenMint(heldBefore, []);
        throw e;
      }

      // THE OVERLAP IS DELETED, NOT ORDERED - this was the last writer of the MLS document that did
      // not go through the persister.
      //
      // Until here it did `save_state` + `saveMlsState`, its own capture racing `persistNow` and
      // `persistMlsStateAfterMutation`; the loser was dropped by the write-if-newer guard, which is
      // the `[MLS] Skipping stale MLS state write (vN < stored vN+1)` line four HEAL-REVOKE rows
      // carried as dirt. Measured 2026-09-06 across five runs: exactly one occurrence in four of
      // them, off by exactly one, absent from the fifth - the signature of two writers meeting once,
      // which is once per connection because that is how often key packages are published. Ordering
      // the two would have left two captures able to interleave; routing through the persister leaves
      // ONE, and `inFlightEncrypted` means it cannot race itself.
      //
      // CAPTURING FRESH IS ALSO CORRECT, which is why the four pre-captured snapshots above are gone
      // rather than threaded down here. Every one of the four branches leaves the private halves in
      // `this.client`: the worker's state is installed by `reloadClientFromState` when the swap holds,
      // and all three other branches mint on the live client. A capture taken now therefore contains
      // what a capture taken there did, and cannot be staler than the state it describes.
      //
      // And it gains the ratchet bookkeeping this path never did: `persistCheckpoint` stages the send
      // counts INTO the state it writes (`stagePersisted`), so the generations this checkpoint makes
      // durable are credited instead of being re-burnt on the next load.
      //
      // AWAITED BEFORE THE PUBLISH BELOW, AND A FAILURE PUBLISHES NOTHING: a key package whose private
      // half is not on disk is a `NoMatchingKeyPackage` waiting for the first peer that consumes it.
      // Until 2026-12-05 the failure was logged and the round published anyway. Now what the round
      // minted is TAKEN BACK from the live client, as the native mint takes back its own (the mint and
      // its write are atomic in memory too), and the failure is thrown typed for the caller to say once.
      try {
        await persistMlsStructuralCheckpoint({ mlsService: this });
      } catch (e) {
        const takenBack = this.takeBackUnwrittenMint(heldBefore, poolPackages);
        // CLASSIFIED AT THE THROW (re-review of #4461): only a checkpoint that failed at its export or
        // its store is a state that could not be written. Rows not stored yet (`rows`, transient), a
        // refused write and an ambiguous failure keep their own type and line.
        throw e instanceof MlsCheckpointNotWrittenError && e.step !== 'rows'
          ? new KeyPackageRoundNotWrittenError(e, takenBack)
          : e;
      }
    } finally {
      if (this.mintWriteInFlight === writing) this.mintWriteInFlight = null;
      writeSettled();
    }

    // The fallback (always refreshed on connection), then the pool; a pool never sent is forgotten.
    await this.publishMintedRound(fallback, poolPackages);

    return fallback;
  }

  /** The checkpoint of a round's mint, while it runs - see {@link generateKeyPackageImpl}. */
  private mintWriteInFlight: Promise<void> | null = null;

  /**
   * Takes back from the live client what a round minted and never wrote: the pool it returned, and
   * the last-resort it minted when none was held before it (`heldBefore` is the one an earlier
   * checkpoint wrote, and stays). In memory only - the disk never held them - so the next
   * checkpoint writes a state without them, and the next round mints again.
   *
   * @returns how many bundles the client dropped
   */
  private takeBackUnwrittenMint(
    heldBefore: DatedKeyPackage | undefined,
    pool: DatedKeyPackage[]
  ): number {
    const publics = pool.map((kp) => kp.bytes);
    const heldNow = heldBefore ? undefined : heldLastResortKeyPackage(this.client);
    if (heldNow) publics.push(heldNow.bytes);
    if (publics.length === 0) return 0;
    try {
      return this.client.forget_key_packages(publics) as number;
    } catch (e) {
      console.error(
        `[MLS] key package round: the ${publics.length} bundle(s) it minted and never wrote could NOT be taken back - a later round may publish one whose private half is not on disk: ${String(e).slice(0, 200)}`
      );
      return 0;
    }
  }

  /**
   * WASM client wrapper - stages an Add commit WITHOUT merging via `this.client.add_members_bulk`.
   * Returns `[commit, welcome, added_indices, skipped, group_info]`; `group_info` is the base for
   * the epoch the commit creates. `added_indices` are the positions
   * in `keyPackages` actually included in the commit - WASM silently skips invalid key packages and
   * ones already belonging to an existing member, so a bare count would misalign whenever a skip
   * isn't the very last entry. `skipped` lists `{ index, reason }` for every INVALID/undeserializable
   * KeyPackage (not the already-member dedup), the reason typed in Rust, surfaced so the loss is not silent. [[C5]]
   */
  protected async stageAddMembers(
    groupId: string,
    devices: Array<{ keyPackage: Uint8Array; identity: string }>,
    intent: Uint8Array
  ): Promise<{
    commit: Uint8Array;
    welcome?: Uint8Array;
    groupInfo: Uint8Array;
    addedIndices: number[];
    skipped: SkippedKeyPackage[];
  }> {
    const res = this.client.add_members_bulk(
      groupId,
      devices.map((d) => d.keyPackage),
      devices.map((d) => d.identity),
      intent
    );
    return {
      commit: res[0] as Uint8Array,
      welcome: res[1] as Uint8Array | undefined,
      addedIndices: res[2] as number[],
      skipped: (res[3] as SkippedKeyPackage[] | undefined) ?? [],
      groupInfo: res[4] as Uint8Array,
    };
  }

  /** WASM client wrapper - `replace_device`, `[commit, welcome, group_info]`, staged not merged
   *  and recorded with `intent` in the same call. */
  protected async stageReplaceDevice(
    groupId: string,
    identity: string,
    keyPackage: Uint8Array,
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; welcome: Uint8Array; groupInfo: Uint8Array }> {
    const res = this.client.replace_device(groupId, identity, keyPackage, intent);
    return {
      commit: res[0] as Uint8Array,
      welcome: res[1] as Uint8Array,
      groupInfo: res[2] as Uint8Array,
    };
  }

  /**
   * IndexedDB answered, and answered "nothing" (an empty record counts as nothing - `stateOrAbsent`).
   * A failed read throws out of `loadMlsState`, which `reenrolLostState` reads as "not proven".
   */
  protected async savedStateProvenAbsent(): Promise<boolean> {
    return (await loadMlsState(this.userId)) === null;
  }

  /** WASM client wrapper - `vet_key_package`, the Rust verdict on binding and pin. */
  protected async vetKeyPackageNative(
    keyPackage: Uint8Array,
    identity: string
  ): Promise<KeyPackageVerdict> {
    return this.client.vet_key_package(keyPackage, identity) as KeyPackageVerdict;
  }

  /** WASM client wrapper - `pinned_signature_keys`, `{ keys, anchored, reaffirmations }` or `undefined`. */
  protected async pinnedSignatureKeysNative(
    userId: string,
    deviceId: string
  ): Promise<DevicePin | null> {
    const pin = this.client.pinned_signature_keys(userId, deviceId) as DevicePin | undefined;
    return pin ?? null;
  }

  /** WASM client wrapper - `removal_epochs`, a `Float64Array` of epochs. */
  protected async removalEpochsNative(groupId: string, userId: string): Promise<number[]> {
    return Array.from(this.client.removal_epochs(groupId, userId));
  }

  /** WASM client wrapper - `membership_evidence`, JSON from Rust (`MembershipEvidence`, camelCase). */
  protected async membershipEvidenceNative(
    groupId: string,
    userId: string
  ): Promise<MembershipEvidence> {
    return JSON.parse(this.client.membership_evidence(groupId, userId)) as MembershipEvidence;
  }

  /** WASM client wrapper - `take_device_events`, JSON from Rust (`DeviceEvent`, camelCase). */
  protected async takeDeviceEventsNative(): Promise<DeviceEvent[]> {
    return JSON.parse(this.client.take_device_events()) as DeviceEvent[];
  }

  /** WASM client wrapper - stages a Remove commit for all devices of the given users (no merge). */
  protected async stageRemoveMembers(
    groupId: string,
    userIds: string[],
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const jsArray = userIds.reduce((arr, id) => {
      arr.push(id);
      return arr;
    }, [] as string[]);
    const res = this.client.remove_members(groupId, jsArray, intent);
    return { commit: res[0] as Uint8Array, groupInfo: res[1] as Uint8Array };
  }

  /** WASM client wrapper - stages a Remove commit for specific device identities (no merge). */
  protected async stageRemoveMembersByDevice(
    groupId: string,
    deviceIdentities: string[],
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const jsArray = deviceIdentities.reduce((arr, id) => {
      arr.push(id);
      return arr;
    }, [] as string[]);
    const res = this.client.remove_members_by_device(groupId, jsArray, intent);
    return { commit: res[0] as Uint8Array, groupInfo: res[1] as Uint8Array };
  }

  /** WASM client wrapper - stages a refresh of this device's own leaf (no merge). */
  protected async stageSelfUpdate(
    groupId: string,
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const res = this.client.self_update(groupId, intent);
    return { commit: res[0] as Uint8Array, groupInfo: res[1] as Uint8Array };
  }

  /** WASM client wrapper - when this device's leaf was minted, `null` once a commit replaced it. */
  protected async ownLeafMintedAt(groupId: string): Promise<number | null> {
    return this.client.own_leaf_minted_at(groupId) ?? null;
  }

  /** WASM client wrapper - this device's leaf key as hex, `null` with no own leaf. */
  protected async ownLeafKey(groupId: string): Promise<string | null> {
    const key = this.client.own_leaf_encryption_key(groupId);
    return key ? toHex(key) : null;
  }

  /** WASM client wrapper - whether this device's context is the one the served base describes. */
  protected async ownContextMatchesBase(groupId: string, groupInfo: Uint8Array): Promise<boolean> {
    return this.client.own_context_matches_base(groupId, groupInfo);
  }

  /** WASM client wrapper - see {@link BaseMlsService.pendingSubmission}. */
  protected async pendingSubmission(groupId: string): Promise<PendingSubmissionRead> {
    const res = this.client.pending_submission(groupId) as unknown[];
    if (res[0] === 'none' || res[0] === 'unreadable') return { status: res[0] };
    return {
      status: 'recorded',
      record: {
        intent: res[1] as Uint8Array,
        baseEpoch: res[2] as number,
        commit: res[3] as Uint8Array,
        groupInfo: res[4] as Uint8Array,
        welcome: (res[5] as Uint8Array | undefined) ?? undefined,
        addedIndices: res[6] as number[],
      },
    };
  }

  /** WASM client wrapper - see {@link BaseMlsService.mergePendingCommitOwingWelcome}. */
  protected async mergePendingCommitOwingWelcome(
    groupId: string,
    recipients: string[]
  ): Promise<void> {
    this.client.merge_pending_commit_owing_welcome(groupId, recipients);
  }

  /** WASM client wrapper - see {@link BaseMlsService.owedWelcomes}. */
  protected async owedWelcomes(): Promise<OwedWelcome[]> {
    return (this.client.owed_welcomes() as unknown[][]).map((w) => ({
      groupId: w[0] as string,
      welcome: w[1] as Uint8Array,
      ratchetTree: w[2] as Uint8Array,
      recipients: w[3] as string[],
    }));
  }

  /** WASM client wrapper - see {@link BaseMlsService.welcomeDelivered}. */
  protected async welcomeDelivered(
    groupId: string,
    recipient: string,
    welcome: Uint8Array
  ): Promise<void> {
    this.client.welcome_delivered(groupId, recipient, welcome);
  }

  /** WASM client wrapper - see {@link BaseMlsService.groupsWithPendingCommit}. */
  protected async groupsWithPendingCommit(): Promise<string[]> {
    return this.client.groups_with_pending_commit();
  }

  /** WASM client wrapper - merges the pending staged commit (server accepted). */
  protected async mergePendingCommit(groupId: string): Promise<void> {
    this.client.merge_pending_commit(groupId);
  }

  /** WASM client wrapper - clears the pending staged commit (server rejected, no fork). */
  protected async clearPendingCommit(groupId: string): Promise<void> {
    this.client.clear_pending_commit(groupId);
  }

  /** WASM client wrapper - exports the post-merge ratchet tree for the Welcome. */
  protected async exportRatchetTree(groupId: string): Promise<Uint8Array> {
    return this.client.export_ratchet_tree(groupId) as Uint8Array;
  }

  /** WASM getEpoch() reads live in-memory state, so the sync value is already authoritative. */
  protected async freshEpoch(groupId: string): Promise<number> {
    return this.getEpoch(groupId);
  }

  /** WASM client wrapper - exports the self-contained GroupInfo (external-join base). */
  protected async exportGroupInfo(groupId: string): Promise<Uint8Array> {
    return this.client.export_group_info(groupId) as Uint8Array;
  }

  /** WASM client wrapper - `external_join_tree_identities`. */
  protected async externalJoinTreeIdentitiesIn(groupInfoBytes: Uint8Array): Promise<string[]> {
    return Array.from(
      this.client.external_join_tree_identities(groupInfoBytes) as ArrayLike<string>,
      String
    );
  }

  /** WASM client wrapper - `external_join_standing`. */
  protected async externalJoinStandingIn(
    groupInfoBytes: Uint8Array
  ): Promise<ExternalJoinStanding> {
    return parseExternalJoinStanding(this.client.external_join_standing(groupInfoBytes));
  }

  /** WASM client wrapper - builds an external commit from a served GroupInfo and stages it. Returns
   *  [group_id, commit] from the WASM boundary. */
  protected async joinByExternalCommit(
    groupInfoBytes: Uint8Array
  ): Promise<{ groupId: string; commit: Uint8Array }> {
    const res = this.client.join_by_external_commit(groupInfoBytes) as unknown as [
      string,
      Uint8Array,
    ];
    return { groupId: res[0], commit: res[1] };
  }

  /** WASM client wrapper - calls `this.client.process_welcome` and returns the derived groupId. */
  async processWelcome(welcomeBytes: Uint8Array, ratchetTreeBytes?: Uint8Array): Promise<string> {
    return this.client.process_welcome(welcomeBytes, ratchetTreeBytes);
  }

  /**
   * WASM client wrapper - encrypts via `send_authored_message_bytes`, which appends this device's
   * author signature (`mls-core/src/authorship.rs`) and advances the live send ratchet. Ordering
   * and persistence: `sendMessage`.
   */
  protected async encryptForSend(
    groupId: string,
    messageBytes: Uint8Array
  ): Promise<AuthoredFrame> {
    const frame = this.client.send_authored_message_bytes(groupId, messageBytes) as {
      ciphertext: Uint8Array;
      authorProof: Uint8Array;
    };
    return { sealed: frame.ciphertext, authorProof: frame.authorProof };
  }

  /** WASM client wrapper - see {@link IMlsService.takeForkFindings}. */
  async takeForkFindings(): Promise<ForkFinding[]> {
    return this.client.take_fork_findings() as ForkFinding[];
  }

  /** WASM client wrapper - decrypts a raw MLS ciphertext via `this.client.process_incoming_message_with_sender`; returns null for commit or proposal frames. */
  async processIncomingMessage(
    groupId: string,
    messageBytes: Uint8Array,
    envelope?: EnvelopeSender,
    keepAs?: string
  ): Promise<DecryptedApplication | null> {
    // ONE WASM CALL spends the generation and, for a key-group frame, keeps the plaintext
    // (mls-desync-prevention section 11): no checkpoint can export between the two.
    const result = (
      keepAs === undefined
        ? this.client.process_incoming_message_with_sender(groupId, messageBytes)
        : this.client.process_incoming_message_kept(groupId, messageBytes, keepAs)
    ) as {
      data: Uint8Array;
      sender: string | null;
      author: AuthorVerdict;
    } | null;
    if (!result) return null;
    if (keepAs !== undefined) {
      noteFrameKept(this.userId, keepAs, result.sender, result.data);
    }
    assertVerifiedSender(groupId, envelope, result.sender);
    return { plaintext: result.data, author: result.author };
  }

  /** Single WASM crossing for an ordered page of ciphertexts (history catch-up / fallback path). */
  async processIncomingMessagesBatch(
    groupId: string,
    messages: Uint8Array[]
  ): Promise<MlsBatchProcessResult[]> {
    return wasmClientDecryptPage(this.client, groupId, messages);
  }

  /**
   * Off-thread decrypt session for history catch-up.
   *
   * Holds the MLS client mutex from snapshot to commit so the live client is never mutated
   * concurrently, runs a persistent worker that accumulates the ratchet across pages, and
   * reloads the live client a single time on {@link MlsDecryptSession.finish}. If the worker
   * cannot start, falls back to the sequential live-client session under the same held lock.
   */
  override async createDecryptSession(groupId: string): Promise<MlsDecryptSession> {
    if (!this.useCryptoWorker || typeof Worker === 'undefined') {
      return super.createDecryptSession(groupId);
    }

    // The lock FIRST, then the gate, then the sends already past it, then the snapshot
    // (`beginCatchUpAfterSends` carries the whole argument). Without the wait, a send that passed the
    // gate just before it closed encrypted after the snapshot and the swap below was refused for it
    // (17 times in one restore, 2026-11-24). The gate is never closed before the lock: a holder of
    // the lock that awaited a send would then wait on a catch-up that waits on it (the drain awaits
    // no send since mls-desync-prevention section 10; the order keeps any holder safe).
    const release = await this.messageScheduler.acquireMlsLock(this.catchUpMutexHolder(groupId));
    try {
      await this.beginCatchUpAfterSends(groupId, true);
    } catch (e) {
      // Nothing in the wait rejects today; a future one that does must not leave the gate closed
      // and the lock held for ever.
      console.error(`[MLS] catch-up (${groupId.slice(0, 8)}...) could not open:`, e);
      this.endCatchUp(groupId);
      release();
      throw e;
    }

    // Remembers where the live client stood. The gate is the fix; the count is the proof it held -
    // if it ever differs at the swap, a send got through and the state about to be installed would
    // undo it.
    const mutationsAtSnapshot = this.liveMutations;

    let workerSession: Awaited<ReturnType<typeof createMlsCryptoWorkerSession>> | null;
    try {
      const snapshot = (this.client.save_state(undefined) as Uint8Array).slice();
      workerSession = await createMlsCryptoWorkerSession(
        {
          userId: this.userId,
          deviceId: this.deviceId,
          groupId,
          state: snapshot,
        },
        this.pageWorkers?.crypto
      );
    } catch (e) {
      // Worker bootstrap failed - degrade to the sequential live-client path for this session.
      console.warn('[MLS] crypto worker session bootstrap failed, sequential fallback:', e);
      workerSession = null;
    }

    if (!workerSession) {
      const seq = await super.createDecryptSession(groupId);
      return {
        advancesLiveState: seq.advancesLiveState,
        decryptPage: (msgs) => seq.decryptPage(msgs),
        finish: async () => {
          try {
            return await seq.finish();
          } finally {
            // The sequential path mutates the live client in place: no snapshot, so no swap and no
            // rewind - nothing here can rewind a ratchet.
            this.endCatchUp(groupId);
            release();
          }
        },
      };
    }

    const session = workerSession;
    let usedWorker = false;
    return {
      // The worker's advance reaches the live client only at `finish`, after the walk's rows.
      advancesLiveState: false,
      async decryptPage(messageBytesList: Uint8Array[]) {
        if (messageBytesList.length === 0) return [];
        usedWorker = true;
        // Page failure rejects: the caller stops feeding pages and calls finish(),
        // which restores the live client from the untouched snapshot (state discarded).
        return session.decryptPage(messageBytesList);
      },
      finish: async () => {
        try {
          if (usedWorker) {
            const finalState = await session.finalize();
            /**
             * The gate in `sendMessage`, with the sends past it waited out before the snapshot
             * (`beginCatchUpAfterSends`), makes this unreachable, and it is kept anyway: the
             * gate is an ORDERING and this is an INVARIANT. A future send path that forgets to wait
             * must be caught here rather than corrupt a ratchet silently - which is precisely how
             * WP-FALSELOSS-2 survived three sessions of looking straight at it.
             *
             * Refusing costs nothing: the decrypted plaintexts were already handed to the caller,
             * so only the catch-up's ratchet advance is thrown away, and the next replay redoes it.
             */
            // The REFUSAL reports itself (`installUnlessOvertaken` warns with the reason); the verdict
            // is handed to the walk, which publishes its seen marks only for an installed advance
            // (`publishWalkMarks`) - a mark for a discarded advance skips frames nobody read.
            return await this.installUnlessOvertaken(
              `catch-up (${groupId.slice(0, 8)}…)`,
              mutationsAtSnapshot,
              () => this.reloadClientFromPlainState(finalState)
            );
          }
          // Nothing decrypted: the live client already holds everything this session touched.
          return true;
        } catch (e) {
          // A page or finalize failed: leave the live client at the untouched snapshot
          // (worker mode never mutates it). The conversation is retried on the next catch-up.
          console.warn('[MLS] decrypt session finalize failed, live client left at snapshot:', e);
          return false;
        } finally {
          this.endCatchUp(groupId);
          session.dispose();
          release();
        }
      },
    };
  }

  /** WASM client wrapper - calls `this.client.export_secret` to derive keying material for channel encryption. */
  async exportSecret(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<Uint8Array> {
    if (!this.client) throw new Error('WC not initialized');
    return this.client.export_secret(groupId, label, context, keyLen);
  }

  /** WASM client wrapper - `export_secret_at_epoch`: the secret and the epoch it ran at, atomically. */
  async exportSecretAtEpoch(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<{ secret: Uint8Array; epoch: number }> {
    if (!this.client) throw new Error('WC not initialized');
    return this.client.export_secret_at_epoch(groupId, label, context, keyLen);
  }

  /** WASM client wrapper - publishes this device's static fallback KeyPackage to the delivery service, including device name/OS metadata. */
  async publishKeyPackage(keyPackage: DatedKeyPackage): Promise<void> {
    const base64 = toBase64(keyPackage.bytes);
    const storedName =
      localStorage.getItem(ACCOUNT_KEY.deviceName(this.userId, this.deviceId)) || undefined;
    await this.delivery.registerDeviceKeyPackage({
      keyPackageBase64: base64,
      notAfterSecs: keyPackage.notAfterSecs,
      deviceName: storedName,
      deviceOs: detectRuntimeDeviceOs(),
      deviceAppVersion: getClientAppVersion(),
      // The web composes nothing from a native copy: it states 0 (the server then keeps the names).
      composedTitlesVersion: 0,
    });
  }

  /**
   * See {@link BaseMlsService.heldGroupsKnown}: the WASM module is read live, so the list is known
   * exactly when a client exists - before one, `getLocalGroups()` answers `[]`, which says nothing.
   */
  override heldGroupsKnown(): boolean {
    return this.client !== null && this.client !== undefined;
  }

  /** WASM client wrapper - returns all MLS group IDs known to the WASM module via `this.client.get_groups`. */
  getLocalGroups(): string[] {
    if (!this.client) return [];
    return Array.from(this.client.get_groups() as Iterable<string>);
  }

  /**
   * WASM client wrapper - `is_group_active`. See {@link IMlsService.isGroupActive}.
   *
   * THROWS rather than answering `false` when the client is not ready: "not loaded yet" and "we
   * were removed" are opposite facts, and the caller retires a conversation on the second.
   */
  async isGroupActive(groupId: string): Promise<boolean> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read membership of ${groupId}`);
    return this.client.is_group_active(groupId);
  }

  /**
   * WASM client wrapper - every leaf identity (`userId:deviceId`) in the group's ratchet tree.
   *
   * THROWS rather than answering `[]` when the group is not held: an empty tree and a group this
   * device does not have are opposite facts, and the caller that reconciles a roster against it
   * would read the second as "every member has left" and remove them all.
   */
  async getGroupMemberIdentities(groupId: string): Promise<string[]> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read ${groupId}'s tree`);
    return Array.from(this.client.get_member_identities(groupId) as Iterable<string>);
  }

  /** WASM client wrapper - classifies a group for the admission rule. */
  async setAdmissionPolicy(groupId: string, policy: 'closed' | 'open'): Promise<void> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot classify ${groupId} (${policy})`);
    this.client.set_admission_policy(groupId, policy);
  }

  /** WASM client wrapper - the tree's signature key for one leaf, or null when it has none. */
  async memberSignatureKey(groupId: string, identity: string): Promise<Uint8Array | null> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read ${groupId}'s tree`);
    return (this.client.member_signature_key(groupId, identity) as Uint8Array | undefined) ?? null;
  }

  /** WASM client wrapper - `leaf_holding_key_of`, the leaf carrying a package's key, or null. */
  async leafHoldingKeyOf(groupId: string, keyPackage: Uint8Array): Promise<string | null> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read ${groupId}'s tree`);
    return (this.client.leaf_holding_key_of(groupId, keyPackage) as string | undefined) ?? null;
  }

  /**
   * WASM client wrapper - the key group's clean run at its current epoch. The run may be (re)started
   * by this read, which dirties the state; the next checkpoint persists it with the tree.
   */
  async graineRun(groupId: string): Promise<GraineRunReading> {
    if (!this.client)
      throw new Error(`[MLS] WASM client not ready - cannot read ${groupId}'s Graine run`);
    return this.client.graine_run(groupId) as GraineRunReading;
  }

  /** The WASM crate's Ed25519 free functions (`wasmGraineSignatureEngine`). */
  graineSignatureEngine(): GraineSignatureEngine {
    return wasmGraineSignatureEngine();
  }

  /** The WASM crate's HPKE free functions (`wasmHistorySealEngine`). */
  historySealEngine(): HistorySealEngine {
    return wasmHistorySealEngine();
  }

  /** WASM client wrapper - this device's credential key signs `message` (a v2 endorsement). */
  async signWithDeviceCredential(message: Uint8Array): Promise<Uint8Array> {
    if (!this.client) throw new Error('[MLS] WASM client not ready - cannot sign an endorsement');
    return this.client.sign_with_device_credential(message) as Uint8Array;
  }

  /** WASM client wrapper - returns the current MLS epoch for a group via `this.client.get_epoch`, or 0 if unavailable. */
  getEpoch(groupId: string): number {
    if (!this.client) return 0;
    try {
      return this.client.get_epoch(groupId) as number;
    } catch {
      return 0;
    }
  }

  /** WASM client wrapper - calls `this.client.forget_group` to drop local MLS state for the given group. */
  forgetGroup(groupId: string, minEpoch = 0): void {
    if (!this.client) return;
    try {
      this.client.forget_group(groupId, minEpoch);
    } catch (e) {
      console.warn('[MLS] forgetGroup error:', e);
    }
  }

  /** WASM client wrapper - whether a public KeyPackage lists the conversation-kind type. */
  protected async keyPackageListsConversationKind(keyPackageBytes: Uint8Array): Promise<boolean> {
    return this.client.key_package_lists_conversation_kind(keyPackageBytes) as boolean;
  }

  /** WASM client wrapper - checks via `this.client.key_package_has_private` that we hold the KeyPackage's private key. */
  protected async keyPackageHasPrivate(keyPackageBytes: Uint8Array): Promise<boolean> {
    return this.client.key_package_has_private(keyPackageBytes) as boolean;
  }

  /**
   * WASM client wrapper - drops private bundles no peer can hold (a confirmed purge, a pool never
   * sent), and WRITES the smaller state when it removed anything.
   *
   * `forget_key_packages` only marks the snapshot dirty, and nothing guaranteed a save followed:
   * the unsent-pool forget runs on a round that FAILED, after which no checkpoint is owed, so the
   * reload would bring the forgotten bundles back - the native twin persists for the same reason.
   * A forget that removed nothing writes nothing.
   */
  protected async forgetKeyPackages(publicKeyPackages: Uint8Array[]): Promise<number> {
    const forgotten = this.client.forget_key_packages(publicKeyPackages) as number;
    if (forgotten > 0) {
      await persistMlsStructuralCheckpoint({ mlsService: this });
    }
    return forgotten;
  }
}
