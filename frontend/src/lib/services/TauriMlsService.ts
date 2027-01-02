import { Log } from '$lib/utils/Log';
import {
  kindToParts,
  readingFromParts,
  type ConversationKindReading,
  type ConversationKindSpec,
} from '$lib/mls-client/conversationKind';
import type { GraineSignatureEngine } from '$lib/crypto/graineV2';
import { tauriGraineSignatureEngine } from '$lib/mls-client/tauriGraineSignatureEngine';
import { tauriHistorySealEngine } from '$lib/mls-client/tauriHistorySealEngine';
import type { HistorySealEngine } from '$lib/crypto/historySeal';
import { getClientAppVersion } from '$lib/utils/appVersion';
import { isChannelEventFrame, isHeartbeatFrame } from '$lib/mls-client/channelEventTypes';
import { handlePresencePushFrame, isPresencePushFrame } from '$lib/stores/presencePush';
import { invoke } from '@tauri-apps/api/core';
import { markPersisterDirtyForStructuralChange } from '$lib/mls-client/mlsStatePersisterRegistry';
import {
  isStructuralNativeCommand,
  nativeCommandClass,
  type NativeMlsCommand,
} from '$lib/services/nativeMlsCommands';
import { fetch } from '@tauri-apps/plugin-http';
import NativeWebSocket, { type Message as WsMessage } from '@tauri-apps/plugin-websocket';
import {
  logMlsMetric,
  detectRuntimeDeviceOs,
  SavedStateUnopenedError,
  SavedStateOfAnotherAccountError,
  recoveryOfStateLoadFailure,
  VaultOwnerUnprovenError,
  LocalStateNotReadyError,
  isMlsManagerAbsent,
  isMlsReloadUnreadable,
  isMlsStateNotWritten,
  isMlsStateStale,
  MlsReloadFailedError,
  MlsSessionVacantError,
  type MlsInitOptions,
} from '$lib/mls-client';
import { reportMlsSessionLost } from '$lib/mls-client/mlsSessionLoss';
import {
  mapNativeBatchDecryptResults,
  type BatchDecryptRow,
} from '$lib/mls-client/mlsBatchDecrypt';
import { assertVerifiedSender, type EnvelopeSender } from '$lib/mls-client/verifiedSender';
import { composedTitlesVersionForNative, type AuthoredFrame } from '$lib/mls-client/mlsDeliveryApi';
import type { ForkFinding } from '$lib/mls-client/integrityFindings';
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
import type { SkippedKeyPackage } from '$lib/mls-client/skippedKeyPackage';
import {
  StagedCommitPendingError,
  type OwedWelcome,
  type PendingSubmissionRead,
} from '$lib/mls-client/commitSubmission';
import type {
  DeviceEvent,
  DevicePin,
  KeyPackageVerdict,
  MembershipEvidence,
} from '$lib/mls-client/deviceTrust';
import { KeyPackageRoundNotWrittenError, type DatedKeyPackage } from '$lib/mls-client/keyPackages';
import { liveMlsFrameMessage } from '$lib/mls-client/liveFrame';
import { gatewaySocketUrl } from '$lib/mls-client/frameDelivery';
import {
  GatewayOpenAbandonedError,
  type GatewaySocketOpen,
} from '$lib/mls-client/gatewaySocketOpen';
import { getToken, signOutGeneration } from '$lib/stores/auth';
import { honourOwedNotificationErase } from '$lib/sharing/shareTargetsNative';
import {
  armNotificationStateReport,
  disarmNotificationStateReport,
  notificationStateReport,
} from './notificationReport';
import { pushOutcomeForReport, reconcilePushRegistration } from './PushNotificationService';
import { sanitizeForLog } from '$lib/utils/logSanitize';
import { swallowed } from '$lib/utils/swallowed';
import {
  isCheckpointDeferredByHandOff,
  MlsCheckpointNotWrittenError,
  MlsStateStaleError,
  toBase64,
  toHex,
  type MlsStateWriteLatch,
} from '$lib/utils/hex';
import type { StateLedgerChanges } from '$lib/mls-client/stateLedgers';
import { noteFrameKept } from '$lib/mls-client/keptKeyGroupFrames';
import { isTauriRuntime } from '$lib/utils/openExternal';
import { getLocale } from '$lib/i18n';
import {
  MlsSlotMoveUnfinishedError,
  MlsSlotOwnerUnrecordedError,
  MlsResetUnsettledError,
  mlsStateLoadErrorOf,
} from '$lib/mls-client/mlsStateLoadError';
import { BaseMlsService } from './BaseMlsService';
import { beginBootSpan, endBootSpan, timeBootSpan } from '$lib/mls-client/bootBenchmark';
import { keystoreUnlockPrompt } from './biometric';
import { DELETE_DEVICE_KEY_COMMAND } from './keystoreCommands';
import { onAppForegroundChange } from '$lib/utils/appForeground';
import { isTransportFailure } from '$lib/utils/transportFailure';
import { apiServiceOrigins } from '$lib/utils/apiUrl';
import { createRoutedFetch, webViewFetch } from '$lib/utils/fetchRouting';
import { connectivity } from '$lib/stores/connectivity.svelte';

/**
 * The tail of the ONE queue every `initialiser_mls` of this page runs on - module-level, so two
 * service instances share it.
 *
 * **TWO SIGN-INS OF ONE PAGE NEVER OVERLAP IN THE NATIVE SESSION** (round 3 of the review of #2919):
 * the native side keeps one manager slot and one session generation per process. Queued here, each
 * attempt selects, loads, and installs or is refused before the next one starts. A page that RELOADS
 * gets a new queue while its previous page's attempt may still be loading natively; that one is
 * covered on the native side, where every step of an attempt is checked against the session it
 * claimed and an attempt whose session ended writes nothing (round 4). The SERVICE ends no session
 * after a failed attempt; the LOGIN does, once it has failed - see `mlsHolder` (`client reset`).
 */
let nativeInitQueue: Promise<unknown> = Promise.resolve();

/**
 * Runs `attempt` once every earlier native init of this page has settled, whatever its outcome.
 * Exported for the test that proves two calls do not overlap.
 */
export function queueNativeInit<T>(attempt: () => Promise<T>): Promise<T> {
  const run = nativeInitQueue.then(attempt, attempt);
  nativeInitQueue = run.catch(() => undefined);
  return run;
}
import { ACCOUNT_KEY, keystoreAlias } from '$lib/utils/accountLocalKeys';
import type { MlsServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment';
import {
  connectNativeSocket,
  NATIVE_CONNECT_TIMEOUT_MS,
  startNativeFrames,
} from './nativeSocketConnect';
import { nextPageRingHolder, reportPageGatewaySocket } from './pageGatewaySocket';

/** Native batch result for key package generation plus immediate `mls.bin` persistence. */
/**
 * What the native batch hands back: the two things this side publishes.
 *
 * IT DECLARED A THIRD, `state`, AND NOTHING EVER READ IT. The command persists the blob itself, so
 * the field only ever crossed the IPC boundary to be dropped - and Tauri sends a `Vec<u8>` as a
 * JSON array of integers, which is several bytes of wire per byte of state, on every connection.
 */
interface NativeKeyPackageBatchResult {
  fallback: NativeDatedKeyPackage;
  pool_packages: NativeDatedKeyPackage[];
}

/**
 * One key package from the native mint, with the instant it stops being usable.
 *
 * The expiry crosses the boundary because nothing on this side can recover it: only the Rust crate
 * parses an MLS KeyPackage, and the delivery service stores an opaque string. `notAfterSecs` is
 * seconds since the epoch - see `DatedKeyPackage`, which carries the reasoning.
 */
interface NativeDatedKeyPackage {
  public: number[];
  notAfterSecs: number;
}

/** What `envoyer_message_bytes` did - mirrors `Scellement` in `src-tauri/src/commands/mls.rs`. */
type SealOutcome =
  | { status: 'sealed'; ciphertext: number[]; authorProof: number[] }
  | { status: 'commitPending' };

/** What `recharger_mls_au_resume` did - mirrors `ReloadOutcome` in `src-tauri/src/commands/storage.rs`. */
type ReloadOutcome = 'reloaded' | 'nothing-on-disk' | 'epoch-regression' | 'live-ahead';

/**
 * The close code a LEAVING page sends (RFC 6455 "going away"). The patched websocket plugin
 * (`src-tauri/patches/tauri-plugin-websocket`, `GOING_AWAY`) stops forwarding frames on a connection
 * closed with it: the number is the contract between the two, change both or neither.
 */
export const PAGE_LEAVING_CLOSE_CODE = 1001;

/**
 * MLS service implementation for Tauri (mobile/desktop).
 * Delegates all cryptographic operations to the native Rust side via `invoke()`.
 */
export class TauriMlsService extends BaseMlsService {
  /** The gateway socket - read and written through {@link ws} only, whose setter reports it. */
  private _ws: Awaited<ReturnType<typeof NativeWebSocket.connect>> | null = null;
  /** This instance's name in the native ring's holder set (`page_ring.rs`). */
  private readonly socketHolder = nextPageRingHolder('mls-service');
  private get ws(): Awaited<ReturnType<typeof NativeWebSocket.connect>> | null {
    return this._ws;
  }
  /**
   * THE ONE SEAM THAT HOLDS THE SOCKET, so the one place that says so. Holding it is what makes this
   * page ring an incoming call (the caller's invite is a transport frame, delivered over an open
   * socket only), and the native ring stands back for an app in front only while it is held
   * ({@link reportPageGatewaySocket}). A change is reported; a repeat is not.
   */
  private set ws(next: Awaited<ReturnType<typeof NativeWebSocket.connect>> | null) {
    const before = this._ws !== null;
    this._ws = next;
    if (before !== (next !== null)) reportPageGatewaySocket(this.socketHolder, next !== null);
  }
  /** The `pagehide` listener releasing the native socket with its page (see `connect`). */
  private _pageHideHandler: (() => void) | null = null;
  /** True only while the `pagehide` release runs: the document dies, so nothing may wait on it. */
  private pageLeaving = false;
  /** The `pageshow` listener asking for a new socket when the page SURVIVED its `pagehide`. */
  private _pageShowHandler: (() => void) | null = null;
  private wsUnlisten: (() => void) | null = null;
  /** Consecutive pings sent without any incoming data frame from the server. */
  private missedHeartbeats = 0;
  /** Maximum consecutive pings without any server activity before we force-close (parity WebMlsService). */
  private static readonly MAX_MISSED_HEARTBEATS = 3;
  /** Cache of locally known MLS group IDs, populated after init and updated on group changes. */
  private _knownGroups: Set<string> = new Set();
  /**
   * Whether {@link _knownGroups} was filled from the native manager since the state was loaded.
   * Reset by every load: a cache from the previous state, or none, says nothing about this one.
   */
  private _groupsListed = false;
  /** Last known MLS epoch per group (native); keeps sync `getEpoch()` meaningful on Tauri. */
  private _epochByGroupId: Map<string, number> = new Map();
  /**
   * The stamp of the last reading (or forget) written into the two caches, per group.
   *
   * READINGS ARE LINEARISED BY WHEN THEY STARTED, NOT BY WHEN THEY RESOLVED. Native calls run in the
   * order they were issued, so a reading started later saw a later state - but two awaits can
   * resolve in either order, and the start-up/resume sync reads many groups while commits, merges,
   * joins and forgets keep landing. A stamp taken BEFORE each native read, and a write applied only
   * when no later-started one has been written, is what keeps an older reading from overwriting a
   * newer one, and a sync from resurrecting a group forgotten while it ran.
   */
  private _cacheStamp: Map<string, number> = new Map();
  /**
   * The latest stamp ISSUED per group - set when a reading or a forget STARTS, where
   * {@link _cacheStamp} is set when one is written. The sync reads it to leave alone a group some
   * call is already working on (a create or join whose epoch read has not resolved yet).
   */
  private _touchStamp: Map<string, number> = new Map();
  /** Source of {@link _cacheStamp} values; strictly increasing for the life of the service. */
  private _stampSeq = 0;
  /** In-flight Rust MLS mutations; drained before `saveState` so mls.bin matches `_knownGroups`. */
  private pendingRustMutations: Promise<unknown>[] = [];
  // Device key kept in memory after init() to re-encrypt the MLS state after each
  // message without asking the user for the PIN again.
  private _deviceKeyB64 = '';

  constructor(environment: MlsServiceEnvironment) {
    // THE APP'S ONE ROUTING RULE (`fetchRouting.ts`), not the plugin alone: a READ of a Canari origin
    // goes to the WebView, whose HTTP cache sends `If-None-Match` (the plugin has none, so every
    // per-group read came back 200 with the same body) and reads a body without one IPC call per
    // chunk. Writes stay on the plugin. Both halves come out CONFORMED: the plugin rejects with a
    // bare string where `fetch` throws a TypeError, and the client classifies failures by type.
    super(
      'tauri',
      environment,
      createRoutedFetch(webViewFetch, fetch, () => apiServiceOrigins())
    );
  }

  /**
   * THE ONE DOOR TO RUST FROM THIS PORT, and the hand-off gate's choke point: every native command
   * passes here, named by {@link NATIVE_MLS_COMMANDS}, whose class says what it owes the hand-off of
   * the MLS state to the background engines ({@link NativeCommandClass}). A raw `invoke` in this file
   * is refused by `nativeMlsCommands.test.ts`, so an op added tomorrow is classified or does not build.
   *
   * - `serialized` is accused by name when it runs with the hand-off held: it is ordered by the MLS
   *   mutex or by a gate its caller takes before any hold, and waiting HERE could hold the export's wait.
   * - `export` is accused unless it is the checkpoint the hold's export runs (`persistCheckpoint`).
   * - `read` and `lifecycle` (the resume reload among them) are never gated.
   */
  private async native<T = unknown>(
    command: NativeMlsCommand,
    args?: Record<string, unknown>
  ): Promise<T> {
    switch (nativeCommandClass(command)) {
      case 'serialized':
        this.noteAdvanceWhileHandedOff(command);
        break;
      case 'export':
        this.noteStateWriteWhileHandedOff(command);
        break;
      default:
        break;
    }
    const run = invoke<T>(command, args);
    if (isStructuralNativeCommand(command)) {
      // MARKED WHEN IT SETTLES, success or not (a refusal may have changed part of the state): the
      // continuation is registered before the caller's, so the persister is dirty before it goes on.
      const mark = (): void => markPersisterDirtyForStructuralChange(command);
      void run.then(mark, mark);
    }
    // A STALE REFUSAL IS CLASSIFIED AT THE THROW, FOR EVERY COMMAND THAT CAN WRITE `mls.bin` (the
    // checkpoint, the key-package mint and forget): one place, so no call site reads the code or forgets
    // the re-read. Every other rejection passes untouched.
    return run.catch((e: unknown) => {
      throw this.classifyStaleRefusal(command, e);
    });
  }

  /** The re-read a stale refusal started and that has not answered yet ({@link rereadAfterStaleRefusal}). */
  private staleReread: Promise<void> | null = null;

  /**
   * Turns a native `MLS_STATE_STALE` rejection into {@link MlsStateStaleError} and starts the re-read
   * that is the ONLY answer to it; any other rejection is returned as it came.
   *
   * THE REFUSAL MEANS A BACKGROUND ENGINE WROTE `mls.bin` UNDER THE LIVE MANAGER, which the hand-off
   * gate keeps rare. Nothing was written and the change a mint carried was taken back natively, so the
   * state is as it was and the file is the newer one. Sending the same checkpoint again is refused
   * again; the resume reload is what reads the file, grades it against the live manager (installs it
   * when the live manager holds nothing the file lacks, keeps the live state and reports what a persist
   * erases when it does) and adopts its generation, after which the persister's dirty state is written.
   */
  private classifyStaleRefusal(command: NativeMlsCommand, e: unknown): unknown {
    if (!isMlsStateStale(e)) return e;
    console.error(
      `[MLS][Tauri] ${command} was REFUSED by the mls.bin compare-and-swap (another writer replaced the file since this state read it); nothing was written - re-reading the file`
    );
    this.rereadAfterStaleRefusal();
    return new MlsStateStaleError(e);
  }

  /**
   * Re-reads `mls.bin` after a stale refusal: ONE re-read at a time (concurrent refusals share it), run
   * after the refused checkpoint's own turn has ended, never inside it. The reload is the resume's:
   * its `live-ahead` branch persists the live state through {@link persistCheckpoint}, which would queue
   * behind the turn this call is made from if it were awaited here.
   *
   * A failure is logged and not retried by a timer: the next refusal starts the next re-read, and a
   * refusal is only ever the answer to a write someone asked for.
   */
  private rereadAfterStaleRefusal(): void {
    // A STALE REFUSAL WHILE THE STATE IS HANDED OFF NEVER ENDS THE HAND-OFF: the reload answers the
    // hand-off and releases it, and only the resume's own reload may do that - not a refusal that
    // arrived from a path the hand-off does not gate. Said, and the resume reload reads the file.
    if (this.isHandedOffAwaitingReload) {
      console.error(
        '[MLS][Tauri] a checkpoint was refused by the compare-and-swap while the state is handed off - not re-reading from here, the resume reload reads the file and ends the hand-off'
      );
      return;
    }
    if (this.staleReread) {
      console.log(
        '[MLS][Tauri] a re-read after a stale refusal is already running - this refusal gets no second one; if the file moved after that read, the next refusal re-reads again'
      );
      return;
    }
    this.staleReread = Promise.resolve()
      .then(() => this.reloadStateFromDisk())
      .catch((e: unknown) => {
        console.error(
          '[MLS][Tauri] the re-read after a stale checkpoint refusal failed - the next refusal re-reads again:',
          e
        );
      })
      .finally(() => {
        this.staleReread = null;
      });
  }

  /** Tracks a native invoke so `saveState` can wait for Rust before persisting mls.bin. */
  private trackRustMutation(promise: Promise<unknown>): void {
    this.pendingRustMutations.push(promise);
    void promise.finally(() => {
      const idx = this.pendingRustMutations.indexOf(promise);
      if (idx >= 0) this.pendingRustMutations.splice(idx, 1);
    });
  }

  /** Waits for pending forget/drop invokes before serializing MLS state. */
  private async awaitRustMutations(): Promise<void> {
    const pending = [...this.pendingRustMutations];
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
  }

  /**
   * Re-reads one group's epoch from the native manager into the cache `getEpoch` answers from.
   *
   * Called after EVERY native operation that can move an epoch - a commit applied, a merge, a join,
   * a Welcome - and awaited there, because the synchronous `getEpoch` is read right after them: the
   * commit replay compares it with its target after each commit, and the key-group frame route
   * decides from it whether a gap is closed.
   */
  private async refreshEpochCache(groupId: string): Promise<void> {
    await this.readEpochIntoCache(groupId, this.nextCacheStamp(groupId));
  }

  /**
   * A new stamp for {@link _cacheStamp}, taken BEFORE the native call it will guard. Given a group,
   * it also records that group as touched from now on ({@link _touchStamp}).
   */
  private nextCacheStamp(groupId?: string): number {
    const stamp = ++this._stampSeq;
    if (groupId !== undefined) this._touchStamp.set(groupId, stamp);
    return stamp;
  }

  /** Whether a write under `stamp` may land for `groupId`: nothing started later has been written. */
  private cacheWriteAllowed(groupId: string, stamp: number): boolean {
    return (this._cacheStamp.get(groupId) ?? 0) <= stamp;
  }

  /** Whether no call has started on `groupId` since `stamp` was issued. */
  private untouchedSince(groupId: string, stamp: number): boolean {
    return (this._touchStamp.get(groupId) ?? 0) <= stamp;
  }

  /**
   * Reads `groupId`'s epoch under `stamp` and writes it, unless a later-started reading or a forget
   * was written meanwhile (see {@link _cacheStamp}).
   */
  private async readEpochIntoCache(groupId: string, stamp: number): Promise<void> {
    let epoch: number | null;
    let failure: unknown = null;
    try {
      epoch = await this.native<number>('obtenir_epoch', { groupId });
    } catch (err) {
      epoch = null;
      failure = err;
    }
    if (!this.cacheWriteAllowed(groupId, stamp)) return;
    this._cacheStamp.set(groupId, stamp);
    if (epoch !== null) {
      this._epochByGroupId.set(groupId, epoch);
      // An epoch the manager answered proves it holds the group: a listing this read overtook skips
      // it (touched since), so the read adds it itself (see `syncGroupCachesFromNative`).
      this._knownGroups.add(groupId);
      logMlsMetric({ kind: 'epoch_cache', platform: 'tauri', groupId, epoch });
      return;
    }
    this._epochByGroupId.delete(groupId);
    // Ordinary for a group just forgotten; for a held one it means `getEpoch` now answers 0.
    if (this._knownGroups.has(groupId)) {
      console.error(
        `[MLS][Tauri] held group ${groupId.slice(0, 8)}... has no readable epoch - getEpoch answers 0 for it:`,
        String(failure)
      );
    }
  }

  /** Resets the heartbeat miss counter whenever a data frame is received from the server. */
  private resetHeartbeatCounter(): void {
    this.missedHeartbeats = 0;
  }

  /** Clears the heartbeat interval. */
  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Starts the 8-second heartbeat interval (zombie detection + ping). */
  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.missedHeartbeats = 0;
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws) {
        this.clearHeartbeat();
        return;
      }
      // Check if the server has sent anything since the last ping (parity WebMlsService).
      this.missedHeartbeats += 1;
      if (this.missedHeartbeats > TauriMlsService.MAX_MISSED_HEARTBEATS) {
        console.warn(
          `[WS] ${this.missedHeartbeats} pings without server response - closing zombie connection`
        );
        this.clearHeartbeat();
        // Unlisten before disconnecting to prevent the Close event from firing
        // disconnectCallback a second time (same pattern as connect() cleanup).
        const deadWs = this.ws;
        this.wsUnlisten?.();
        this.wsUnlisten = null;
        this.ws = null;
        void deadWs.disconnect().catch(swallowed('[WS]', 'disconnect of the dead socket', 'd'));
        this.disconnectCallback?.();
        return;
      }
      this.ws
        .send(JSON.stringify({ type: 'ping' }))
        // The socket closed between the check and the send: the close handler owns the reconnect.
        .catch(swallowed('[WS]', 'keepalive ping', 'd'));
    }, 8_000); // data frame bypasses nginx proxy_read_timeout; keeps presence TTL fresh
  }

  /**
   * Returns true while the native WebSocket instance exists.
   * Unlike WebMlsService (which checks `readyState === OPEN`), the Tauri native WS
   * plugin exposes no `readyState`. `this.ws` is set to null synchronously on every
   * disconnect path (Close event, heartbeat zombie kill, connect() reconnect), so
   * `!== null` is the best available equivalent.
   */
  isWsOpen(): boolean {
    return this.ws !== null;
  }

  /**
   * Opens a NativeWebSocket to the chat gateway under `open.deviceId`, passing the Bearer token in
   * the URL query string for mobile compatibility. Reached through `connect` only.
   *
   * FENCED AFTER EACH AWAIT: the release of the previous socket and the native connect both yield,
   * and a pause landing in either must leave no socket - so `open.isCurrent()` is read after each,
   * and a native socket that arrives for an abandoned open is released rather than assigned.
   */
  protected override async openGatewaySocket(open: GatewaySocketOpen): Promise<void> {
    const { deviceId, ticket } = open;
    // Unlisten + disconnect before reconnecting so the Close event doesn't trigger disconnectCallback.
    // EVERY SHARED FIELD IS LET GO BEFORE THE AWAIT, never after it: once this open yields, a pause
    // and a resume may have handed `ws` and `wsUnlisten` to a LATER open, and a write here would
    // clobber that one's live socket. After each await this open touches only its own locals until
    // the fence says it is still current.
    this.clearHeartbeat();
    const previous = this.ws;
    if (previous) {
      this.wsUnlisten?.();
      this.wsUnlisten = null;
      this.ws = null;
      try {
        await previous.disconnect();
      } catch (e) {
        console.log(
          `[WS] the previous native socket was already gone: ${sanitizeForLog(String(e))}`
        );
      }
    }
    if (!open.isCurrent()) {
      throw new GatewayOpenAbandonedError('paused while the previous socket was released');
    }

    if (!this._visibilityHandler && typeof document !== 'undefined') {
      this._visibilityHandler = () => {
        if (document.visibilityState === 'visible' && !this.ws) {
          this.requestReconnectUnlessPaused('visible again');
        }
      };
      this._onlineHandler = () => {
        if (!this.ws) {
          this.requestReconnectUnlessPaused('network back');
        }
      };
      document.addEventListener('visibilitychange', this._visibilityHandler);
      window.addEventListener('online', this._onlineHandler);
      // THE PAGE LEAVING RELEASES ITS NATIVE SOCKET. The plugin's connection and its `addListener`
      // channel live in RUST and outlive the document: after a WebView reload (a system text-size
      // change) the old page's channel id kept being answered into the new page,
      // `[TAURI] Couldn't find callback id N` every ~15 s (Mi 9T, 2026-10-17). The only recurring
      // Rust-to-JS channel is this socket's, so it is released with the page - the same release
      // the backgrounding path performs, and the next page opens its own. The cause is REASONED,
      // not observed: the reading that closes it is the id no longer repeating after a reload.
      this._pageHideHandler = () => {
        if (!this.ws) return;
        console.log('[WS] page leaving - releasing the native socket and its listener channel');
        this.pageLeaving = true;
        try {
          this.pauseSocket();
        } finally {
          this.pageLeaving = false;
        }
      };
      window.addEventListener('pagehide', this._pageHideHandler);
      // A `pagehide` the page SURVIVES (a bfcache entry restored, a navigation that did not
      // destroy the document) leaves it with no socket and no visibility edge to notice: the
      // restore itself is the trigger, so it asks for the reconnect.
      this._pageShowHandler = () => {
        if (!this.ws) {
          console.log('[WS] page shown again with no socket - reconnecting');
          this.disconnectCallback?.();
        }
      };
      window.addEventListener('pageshow', this._pageShowHandler);
      // THE EDGE THE VISIBILITY API NEVER FIRES ON A PHONE. A backgrounded Android WebView stays
      // `visible` (measured, see `appForeground.ts`), so the handler above cannot see the user
      // coming back; the activity's own foreground event can. Same decision, honest trigger.
      this._foregroundUnsubscribe = onAppForegroundChange((foreground) => {
        if (foreground && !this.ws && this.requestReconnectUnlessPaused('app foreground')) {
          console.log('[WS] app back in the foreground with no socket - reconnecting');
        }
      });
    }

    // On Tauri mobile the cookie is not sent cross-origin, so the single-use ticket carries the
    // credential in the URL query string (the access token never does).
    // Use the same regex as WebMlsService to avoid http:// → wss:// mismatch.
    const wsBase = this.baseUrl.replace(/^https?:/, (m) => (m === 'https:' ? 'wss:' : 'ws:'));
    const { url: wsUrl, redacted } = gatewaySocketUrl(wsBase, deviceId, undefined, ticket);
    console.log(`[WS] Opening connection → ${redacted}`);

    const socket = await connectNativeSocket(
      NativeWebSocket.connect(wsUrl),
      NATIVE_CONNECT_TIMEOUT_MS
    );
    if (!open.isCurrent()) {
      // The pause already settled this open; the socket the plugin handed back is nobody's.
      console.log('[WS] a native socket arrived for an open a pause abandoned - released');
      socket.disconnect().catch((e: unknown) => {
        console.warn(`[WS] releasing the abandoned native socket failed: ${String(e)}`);
      });
      throw new GatewayOpenAbandonedError('paused during the native connect');
    }
    this.ws = socket;
    this.noteSocketOpened();
    console.log(`[WS] Connected to Chat Gateway - device=${sanitizeForLog(deviceId)}`);

    this.wsUnlisten = this.ws.addListener((msg: WsMessage) => {
      // Any incoming frame proves the server is alive - reset heartbeat miss counter (parity WebMlsService).
      if (msg.type !== 'Close') {
        this.resetHeartbeatCounter();
      }

      if (msg.type === 'Close') {
        // Only THIS socket's close releases the shared fields: a later open may own them now.
        if (this.ws !== socket) {
          console.log('[WS] a close arrived for a native socket already replaced - ignored');
          return;
        }
        this.ws = null;
        this.clearHeartbeat();
        const closeData = msg.data as { code: number; reason: string } | null;
        const code = closeData?.code ?? 0;
        const codeDesc =
          code === 1000
            ? 'normal closure'
            : code === 1001
              ? 'server shutting down'
              : code === 1006
                ? 'abnormal closure (no close frame)'
                : code === 1008
                  ? 'policy violation (auth?)'
                  : code === 1011
                    ? 'internal server error'
                    : `code=${code}`;
        console.warn(`[WS] Disconnected - ${codeDesc}, reason="${closeData?.reason ?? ''}"`);
        this.disconnectCallback?.();
        return;
      }

      if (msg.type !== 'Text') return;

      void (async () => {
        try {
          const parsed = JSON.parse(msg.data as string) as Record<string, unknown>;
          const msgType = typeof parsed.type === 'string' ? parsed.type : '';
          // The transport's keepalive, not a message. Parity with `WebMlsService`, through the one
          // predicate both clients ask - see `isHeartbeatFrame`.
          if (isHeartbeatFrame(msgType)) return;
          // Presence push: applied at once, never held behind the MLS inbound gate. A closed
          // socket rejects the send, which is how the store learns to poll again.
          if (isPresencePushFrame(msgType)) {
            handlePresencePushFrame(parsed, (frame) =>
              socket.send(frame).then(
                () => true,
                () => false
              )
            );
            return;
          }
          await this.deliverFrame(parsed, msgType);
        } catch (e) {
          console.error('[WS RCV] Failed to process WebSocket message:', e);
        }
      })();
    });

    // THE PLUGIN HOLDS THE SOCKET'S FRAMES UNTIL NOW: the listener above is registered, so the
    // frames read since `connect` returned (the connect-time welcome drain) are delivered, in order.
    // A refusal means this socket can never deliver: it is dropped and the open fails, to be
    // retried on the reconnect ladder like any failed open.
    try {
      await startNativeFrames(socket);
    } catch (e) {
      // A PAUSE BETWEEN `addListener` AND `listening` CLOSED THIS SOCKET FIRST, and the plugin
      // forgets a connection the page closed before it listened: the refusal is the pause's
      // doing, not a gateway failure. The pause already released everything; the open is simply
      // abandoned (and never reaches the accusing failure path or the suspension probe).
      if (this.ws !== socket || !open.isCurrent()) {
        console.log(`[WS] the native socket was released before its frames were: ${String(e)}`);
        throw new GatewayOpenAbandonedError('paused before the native socket listened');
      }
      this.wsUnlisten?.();
      this.wsUnlisten = null;
      if (this.ws === socket) this.ws = null;
      socket.disconnect().catch((err: unknown) => {
        console.warn(`[WS] releasing the deaf native socket failed: ${String(err)}`);
      });
      throw e;
    }

    // A pause that landed while `listening` was in flight released this socket and nulled `ws`: a
    // heartbeat started now would beat on nothing.
    if (this.ws !== socket) {
      console.log(
        '[WS] the native socket was released while its frames were released - no heartbeat'
      );
      return;
    }
    this.startHeartbeat();

    // Pending queue fetch is handled by initializeConnection() to keep
    // behavior aligned between WebMlsService and TauriMlsService.
  }

  /**
   * Hands ONE parsed gateway frame to the handler its type names - the native half of the routing
   * `WebMlsService` implements for the browser socket. Everything in front of it, the inbound gate
   * included, is shared on {@link BaseMlsService}.
   */
  protected override async routeFrame(
    parsed: Record<string, unknown>,
    msgType: string
  ): Promise<void> {
    if (isChannelEventFrame(msgType)) {
      if (this.onChannelEvent) {
        this.onChannelEvent({ type: msgType, data: parsed.data });
      } else {
        console.warn(`[WS RCV] Received channel event but no onChannelEvent registered.`);
      }
      return;
    }
    if (msgType === 'typing') {
      // Group/DM typing: normalise the flat gateway frame into the channel-event
      // shape so the shared handler updates the typing store uniformly.
      this.onChannelEvent?.({
        type: 'typing',
        data: { groupId: parsed.groupId, userId: parsed.userId, state: parsed.state },
      });
      return;
    }
    if (msgType === 'device_revoked') {
      // Its owner deleted this device. The denylist row is the durable half and would be
      // found at the next login anyway; this is what makes it immediate, so a device
      // declared lost stops holding a live session the moment it is disowned. Never
      // trusted blindly: the frame is addressed to this device by the gateway, and the
      // handler re-checks with the server before wiping anything.
      console.warn('[WS RCV] device_revoked - this device was deleted by its owner');
      this.deviceRevokedCallback?.();
      return;
    }
    if (msgType === 'pin_reset_elsewhere') {
      // The account's PIN was reset from another device, which purged this device's footprint. The
      // session, if it is still unlocked on a PIN-derived key, re-seals its history under the new PIN
      // (owner, 2026-12-02). The frame is sent once: a device that misses it finds the reset on its
      // next reconnect or return to the screen (`pinResetElsewhereSuspected`).
      console.warn('[WS RCV] pin_reset_elsewhere - the account PIN was reset on another device');
      this.pinResetElsewhereCallback?.();
      return;
    }
    if (msgType === 'call_ring') {
      // A group call rings in a group this device was just admitted to (server-held call state).
      this.routeCallRing(parsed);
      return;
    }
    if (msgType === 'call_ring_end') {
      // The relay says the room of a group call is empty: the ring shown here is over.
      this.routeCallRingEnd(parsed);
      return;
    }
    if (msgType === 'key_packages_low') {
      // A claim left this device's one-time pool below half (delivery service, 2026-12-03): top it
      // up now rather than at the next connection.
      this.routeKeyPackagesLow(parsed);
      return;
    }
    if (msgType === 'welcome_request') {
      const requesterUserId = (parsed.requesterUserId as string) || '';
      const requesterDeviceId = (parsed.requesterDeviceId as string) || '';
      const groupId = (parsed.groupId as string) || '';
      console.log(
        `[WS RCV] welcome_request from ${requesterUserId}:${requesterDeviceId} for group ${groupId}`
      );
      this.welcomeRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msgType === 'base_refresh_request') {
      const requesterUserId = (parsed.requesterUserId as string) || '';
      const requesterDeviceId = (parsed.requesterDeviceId as string) || '';
      const groupId = (parsed.groupId as string) || '';
      console.log(
        `[WS RCV] base_refresh_request from ${requesterUserId}:${requesterDeviceId} for group ${groupId}`
      );
      this.baseRefreshRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msgType === 'history_request') {
      const requesterUserId = (parsed.requesterUserId as string) || '';
      const requesterDeviceId = (parsed.requesterDeviceId as string) || '';
      const groupId = (parsed.groupId as string) || '';
      console.log(
        `[WS RCV] history_request from ${requesterUserId}:${requesterDeviceId} for group ${groupId}`
      );
      this.historyRequestCallback?.(requesterUserId, requesterDeviceId, groupId);
      return;
    }
    if (msgType === 'epoch_rejected') {
      console.warn(
        `[WS RCV] Epoch rejected for group ${parsed.groupId} (server epoch: ${parsed.currentEpoch})`
      );
      if (this.onChannelEvent) {
        this.onChannelEvent({
          type: 'epoch_rejected',
          data: { groupId: parsed.groupId, currentEpoch: parsed.currentEpoch },
        });
      }
      return;
    }
    if (parsed.proto && this.messageCallback) {
      const queued = liveMlsFrameMessage(parsed);
      if (queued) this.enqueueMessage(queued, 'live');
    } else if (parsed.proto && !this.messageCallback) {
      console.warn(
        `[WS RCV] a frame carried a proto but no messageCallback is registered - the frame is DROPPED`
      );
    } else if (msgType) {
      // See the same branch in `WebMlsService`: a typed frame that reached no handler is the
      // one failure this layer cannot otherwise show, and it stayed invisible for months.
      console.warn(
        `[WS RCV] frame type "${msgType}" reached no handler - the server is sending ` +
          `something this client does not route (see channelEventTypes)`
      );
    }
  }

  /** Sends a disconnect control frame over the native WebSocket so the gateway removes the presence key immediately. */
  sendDisconnect(): void {
    if (this.ws && this.claimDeparture(this.ws)) {
      this.ws
        .send(JSON.stringify({ type: 'disconnect' }))
        .catch(swallowed('[WS]', 'disconnect control frame (socket already closing?)', 'd'));
    }
  }

  /**
   * Whether this sender may say `disconnect` on `ws`, recorded AT THE DECISION, before the plugin has
   * accepted the frame - unlike the web, which records after its synchronous `send`.
   *
   * Recording on acceptance would bring the duplicate back: the native `send` settles a tick or more
   * later, and the second sender of one departure runs in the same task (the `pagehide` release right
   * after the departure's frame), so it would ask before the first answer came and send again. And a
   * frame the plugin REFUSES is a connection it has already dropped (`Trying to work with closed
   * connection`), on which no later frame can be accepted either - so consuming the claim there loses
   * nothing a retry could have delivered.
   */
  private claimDeparture(ws: object): boolean {
    if (this.departureAlreadySaid(ws)) return false;
    this.noteDepartureSaid(ws);
    return true;
  }

  /**
   * Asks the session to reconnect, UNLESS the socket is paused - then the resume sequence owns the
   * next open and this trigger stands down.
   *
   * THE ORDER IS THE DEFECT THIS REPLACES (1.6.8 logs, 2026-11-09: 176 resumes, each printing
   * `app back in the foreground with no socket - reconnecting` and then TWO `Reconnect request
   * refused - the connection is paused`). The foreground detector, the visibility handler and the
   * resume sequence all fire at the same edge, but the session lifts its pause only after the
   * sequence has reloaded the MLS state and merged the shade (~0.5 s) - lifting it earlier would
   * open a socket on a stale engine. So a trigger that ran before the lift could only be refused,
   * and said so. The pause is the fact; reading it HERE, where the request is made, replaces three
   * requests that were certain to be refused with the one that opens the socket.
   *
   * A `pagehide` pauses the socket too, with no sequence behind it: `pageshow` is the trigger for
   * that, and it does not read the pause.
   *
   * @param trigger What noticed the missing socket, for the one debug line a stand-down leaves.
   * @returns Whether the request was made.
   */
  private requestReconnectUnlessPaused(trigger: string): boolean {
    if (this.isSocketPaused()) {
      console.debug(`[WS] ${trigger} with the socket paused - the resume sequence reconnects`);
      return false;
    }
    this.disconnectCallback?.();
    return true;
  }

  /** Removes the page-lifecycle listeners this class registered, then the base teardown. */
  override destroy(): void {
    disarmNotificationStateReport();
    if (this._pageHideHandler) {
      window.removeEventListener('pagehide', this._pageHideHandler);
      this._pageHideHandler = null;
    }
    if (this._pageShowHandler) {
      window.removeEventListener('pageshow', this._pageShowHandler);
      this._pageShowHandler = null;
    }
    super.destroy();
  }

  /**
   * Sends `disconnect`, then drops the native socket and its heartbeat with no disconnect callback -
   * see {@link IMlsService.pauseSocket}. The listener goes first, so the `Close` the plugin may
   * still deliver cannot report a disconnection either.
   */
  protected override pausePlatformSocket(): void {
    this.clearHeartbeat();
    const ws = this.ws;
    if (!ws) return;
    this.wsUnlisten?.();
    this.wsUnlisten = null;
    this.ws = null;
    if (this.pageLeaving) {
      // THE DOCUMENT IS DYING, SO BOTH CALLS GO OUT NOW. The release below waits for the frame's
      // acceptance before it asks for the native disconnect, and a page that has gone never runs
      // that continuation: the plugin's reader then kept the connection and answered every gateway
      // frame into the dead page's channel, `[TAURI] Couldn't find callback id N` every ~15 s
      // after a reload (iPhone 12, 1.8.2-alpha.8, a language switch: 7 lines in 90 s). The two
      // invocations are not awaited (the page is gone once this returns), so their order at the plugin is
      // not guaranteed: an answer to the frame that beat the close would still be forwarded, but it needs a
      // server round trip against two local IPC calls issued back to back. No watcher is registered, since nobody
      // is left to read what it would learn.
      // Not a second time on a socket the page's departure already said it on (`claimDeparture`).
      const frame = this.claimDeparture(ws)
        ? ws.send(JSON.stringify({ type: 'disconnect' }))
        : Promise.resolve();
      // A CLOSE CODED 1001 ("going away"), NOT `disconnect()`'s 1000: the plugin's reader mutes the
      // connection on it, so the server's answer to this very close - which arrives after the page is
      // gone - is not forwarded into the dead page's channel (`Couldn't find callback id`, one line
      // per reload on the iPhone 12, 1.8.3-alpha.1). Closing with 1000 still left one.
      const release = ws.send({
        type: 'Close',
        data: { code: PAGE_LEAVING_CLOSE_CODE, reason: 'page leaving' },
      });
      void frame.catch((e: unknown) =>
        console.log(`[WS] page leaving: the disconnect frame was not accepted (${String(e)})`)
      );
      void release.catch((e: unknown) =>
        console.log(`[WS] page leaving: the native release was refused (${String(e)}) - released.`)
      );
      console.log('[WS] Page leaving - disconnect frame and native release sent together.');
      return;
    }
    // THE SEND IS THE PROBE. A socket the OS closed under a backgrounding app delivers no `Close`
    // (the listener of a live one would have nulled `this.ws`), but its `send` REJECTS - and the
    // plugin has already dropped such a connection, so `disconnect()` on it can only answer
    // "Trying to work with closed connection" (Mi 9T, 2026-10-06, on every background). The
    // rejection is the fact, known here: release only a socket whose send was accepted.
    // THE CLOSE THAT ARRIVES IN THE WINDOW IS A FACT TOO. The main listener is gone (above), so a
    // `Close` delivered while the `disconnect` frame is in flight or the native release runs - the
    // peer ending the connection as we ask it to - would otherwise be unknown here. A short-lived
    // watcher records it and stays until the release has settled, on every path.
    let closedNatively = false;
    const unwatch = ws.addListener((msg: WsMessage) => {
      if (msg.type === 'Close') closedNatively = true;
    });
    // A socket its departure was already said on skips the frame, so this path has NO probe of its
    // own: whether that earlier send was accepted is not known here. It goes straight to the release,
    // and a refused release is read below as the peer having ended the connection already.
    const said = this.claimDeparture(ws)
      ? ws.send(JSON.stringify({ type: 'disconnect' }))
      : Promise.resolve();
    void said.then(
      () => {
        if (closedNatively) {
          unwatch();
          console.log(
            '[WS] pauseSocket: the socket closed while the disconnect was sent - nothing to release.'
          );
          return;
        }
        ws.disconnect().then(
          () => unwatch(),
          (e: unknown) => {
            unwatch();
            // A REFUSAL MEANS THE PEER HAD ALREADY ENDED THE CONNECTION. Since 2026-11-14 the
            // gateway no longer ends it on `disconnect`: it retires the session, then waits for
            // THIS `disconnect()`'s Close and answers it, so the ordinary path is the success
            // above (docs/wiki/services/chat-gateway.md). Before that it dropped the connection
            // at once and the plugin, which forgets a connection the instant the peer's Close
            // reaches Rust and before it delivers that `Close` here, refused this call - the race
            // of the 2026-11-08 sign-out reading (Mi 9T, 77 ms). What can still refuse is a peer
            // that ended the socket for its own reason (a gateway retired by a release, the
            // network): the frame was ACCEPTED and the session is gone with the connection.
            console.log(
              closedNatively
                ? `[WS] pauseSocket: the peer had already closed the socket (${String(e)}) - released.`
                : `[WS] pauseSocket: the connection was gone before the native release ran (${String(e)}) - released.`
            );
          }
        );
      },
      (e: unknown) => {
        unwatch();
        console.log(
          `[WS] pauseSocket: socket already closed natively (${String(e)}) - nothing to release.`
        );
      }
    );
    console.log('[WS] Paused - disconnect sent, socket released until the next foreground.');
  }

  /** Sends an ephemeral typing signal over the native WebSocket for a DM/group. */
  sendTyping(groupId: string, isTyping: boolean): void {
    if (this.ws) {
      this.ws
        .send(JSON.stringify({ type: 'typing', groupId, state: isTyping ? 'start' : 'stop' }))
        // Best-effort: typing is non-critical.
        .catch(swallowed('[WS]', 'typing signal', 'd'));
    }
  }

  /**
   * Tauri override: when localStorage was cleared (Android WebView eviction / reinstall),
   * restore the original device id from native push_context.json so we don't generate a
   * new id and trigger a credential mismatch against the persisted MLS state.
   */
  protected override async restoreDeviceIdFromNative(userId: string): Promise<string | null> {
    try {
      const ctx = await this.native<{ deviceId?: string; userId?: string } | null>(
        'load_push_context'
      );
      if (ctx?.deviceId && ctx.userId === userId) return ctx.deviceId;
    } catch (error) {
      Log.d('TauriMls', 'no native push context - desktop or file absent', error);
    }
    return null;
  }

  /**
   * Tauri override: writes the id into `push_context.json`, which is the file
   * {@link restoreDeviceIdFromNative} reads back and the one place the WebView cannot evict.
   *
   * Deliberately NOT `store_push_context`: that command needs a device key and a keystore write
   * that succeeds, and its two call sites only reach it after an auth-token refresh returns from
   * the network. This one patches the two identity keys and nothing else, so the backup exists
   * from the moment the id does - offline, in biometric mode, and with the keystore refusing.
   */
  protected override async persistDeviceIdNatively(
    userId: string,
    deviceId: string
  ): Promise<void> {
    await this.native('store_device_identity', { userId, deviceId });
  }

  /**
   * Logs what the `KeyPackage` label in the load-time composition line is made of.
   *
   * THE NATIVE TWIN OF `WebMlsService.logKeyPackageCensus`, and the reason it exists is that it used
   * to have no twin at all: native printed the census from inside `load_or_create`, which is on the
   * awaited path of `initialiser_mls` - in front of the first screen. Measured on the workstation
   * 2026-09-17, 5 groups, 1000-package pool: a cold load costs 24.5 ms with the diagnostic and
   * 12.9 ms without it. The web call site's own docblock already said a thousand deserialised
   * bundles do not belong in front of the connected badge; native was doing exactly that.
   *
   * Best-effort by design, like the web one: a diagnostic that can break a session is worse than no
   * diagnostic, and the caller has nothing to decide on the result.
   */
  logKeyPackageCensus(): void {
    this.native<string>('recenser_key_packages')
      .then((census) => console.log(`[MLS] key package census - ${census}`))
      .catch((e: unknown) => console.warn(`[MLS] key package census unavailable: ${String(e)}`));
  }

  /** Implementation body for init(); resolves device ID from native push context or localStorage, calls `initialiser_mls`, and seeds the known-groups cache. */
  protected async _initImpl(
    userId: string,
    deviceKeyB64: string,
    state?: Uint8Array,
    opts?: MlsInitOptions
  ): Promise<void> {
    // Taken at ENTRY: a sign-out during the native load below must fence the push-context write too.
    const signOutsAtStart = signOutGeneration();
    this.userId = userId;
    this.delivery.userId = userId;
    this._deviceKeyB64 = deviceKeyB64;
    // ONE PREDICATE FOR "THIS DEVICE HAS A SAVED STATE", read three times below - and it is no
    // longer `!!state`, because since 2026-09-15 the login path deliberately leaves the 7,8 MB
    // blob on disk rather than hauling it through the IPC bridge twice ({@link MlsInitOptions}).
    // Every branch here that reacts to a missing state is destructive - a fresh start rotates the
    // device identity - so all three had to learn the difference between "there is none" and
    // "it was not passed".
    const savedStateExists = !!state || opts?.stateOnDisk === true;
    this.freshStart = !savedStateExists;

    // A KEY OF UNPROVEN OWNER WITH NO STATE TO OPEN PROVES NOTHING, and a fresh start would seal a
    // new state under it - another account's key, as far as anything here knows. The login refuses
    // this before calling init; it is restated here so the contract of `vaultOwnerUnproven` does not
    // depend on that caller.
    if (opts?.vaultOwnerUnproven && !savedStateExists) {
      console.warn(
        '[VAULT] unlabelled vault key refused - no saved state to prove the account with'
      );
      throw new VaultOwnerUnprovenError('no_state');
    }

    // Per-user device ID (same rationale as WebMlsService). resolveDeviceId restores
    // from localStorage or the native push_context before generating a fresh id, and
    // is idempotent: a no-op when login already resolved it before the pin-check.
    await this.resolveDeviceId(userId);

    // A KEPT ID WITH A LOST STATE RE-ENROLS AS A NEW DEVICE (`reenrolLostState`). The rotation loads
    // and persists the fresh client itself; the post-init steps below (push context, groups cache)
    // still run, under the new id.
    const reenrolled = !savedStateExists && (await this.reenrolLostState(deviceKeyB64, opts));

    // THE NAME IS THE SAME ON BOTH PLATFORMS ON PURPOSE. `WebMlsService` brackets its own decrypt
    // with `mls-load-state` too, so an Android report and a browser report answer the same question
    // with the same word - which is the only way the two can be compared at all, and the phone is
    // where this block was measured at 1621.9 ms with nothing inside it named.
    beginBootSpan('mls-load-state');
    try {
      if (!reenrolled) {
        await this.loadStateWithKey(
          deviceKeyB64,
          state,
          opts?.stateOnDisk,
          opts?.unattendedKeyRead
        );
      }
      endBootSpan('mls-load-state', { recovered: false });
    } catch (e) {
      // CLOSED HERE RATHER THAN IN A `finally`, because the two exits are not the same measurement:
      // this one is a decrypt that failed and handed the rest of its time to a recovery, and a
      // report that merged them would show a fresh-start boot as a slow load.
      endBootSpan('mls-load-state', { recovered: true });
      // AN UNFINISHED MOVE BETWEEN TWO ACCOUNTS' STATES IS NO VERDICT ON ANY STATE: nothing was opened,
      // so nothing below - a re-seal, a rotation, a reset offered by the gate - may answer it. The
      // move is retried at the next sign-in (`mls_account_state.rs`).
      // Nor is an unsettled PIN reset: the state is set apart until the server answers.
      if (
        e instanceof MlsSlotMoveUnfinishedError ||
        e instanceof MlsSlotOwnerUnrecordedError ||
        e instanceof MlsResetUnsettledError
      ) {
        throw e;
      }
      // A failed load is answered by WHAT IS KNOWN about the state (`recoveryOfStateLoadFailure`):
      // rotated away only when no PIN can open it, or when it may be a PIN rotated elsewhere and
      // the caller did not ask to pause; never for a cause that proves nothing about the bytes.
      // With no state there is nothing to blame, and the failure propagates as itself.
      let cause = this.classifyStateLoadFailure(e);

      // THE SLOT `mls.bin` HOLDS ONE ACCOUNT'S STATE, AND A RECORD BESIDE IT SAYS WHOSE IT IS. Since
      // 2026-11-02 `initialiser_mls` parks the previous account's state before it reads the slot
      // (`mls_account_state.rs`), so a record naming another account here means that switch was
      // refused - and this account's key was never going to open the state. Every branch
      // below either writes (the re-seal, the rotation) or hands the gate a reset that deletes it. So
      // it is refused first, whatever the cause, and NOTHING is written. Only a record naming someone
      // else proves it: no record is absence of proof (`mls_state_owner`).
      if (savedStateExists) {
        const owner = await this.savedStateOwner();
        if (owner !== null && owner !== userId) {
          console.warn(
            `[MLS] The saved state is recorded as another account's (${cause}) - nothing rotated, nothing written; the gate withholds the reset`
          );
          throw new SavedStateOfAnotherAccountError(e);
        }
      }

      // A KEY OF UNPROVEN OWNER IS REFUSED BEFORE ANY RECOVERY CAN RUN, because every recovery below
      // writes: the legacy re-seal persists `mls.bin`, and a rotation replaces it. `mls.bin` is one
      // file per install, so with the unlabelled vault of the account that signed in before, a
      // `mismatch` here is THAT account's state - and rotating it away was the data loss this
      // refusal exists for (see `MlsInitOptions.vaultOwnerUnproven`).
      if (opts?.vaultOwnerUnproven) {
        const refusal = cause === 'mismatch' ? 'mismatch' : 'unopenable';
        console.warn(
          `[VAULT] unlabelled vault key refused on the saved state (${cause}) - nothing rotated, nothing written; PIN gate next`
        );
        throw new VaultOwnerUnprovenError(refusal);
      }

      // A snapshot written before v0.11.0 sits in the Argon2id envelope and cannot decrypt with
      // the device key, which is indistinguishable here from a key rotated on another device.
      // Retry once letting Rust try that envelope: on success it re-seals and persists mls.bin.
      // Must not `return` on success - the push-context write below this block still has to run.
      let migrated = false;
      if (cause === 'undecryptable' && savedStateExists && opts?.legacyPin) {
        try {
          await this.invokeInit(deviceKeyB64, state, opts.legacyPin, opts.stateOnDisk);
          migrated = true;
          console.log('[MLS] Pre-v0.11.0 mls.bin re-sealed under the device key.');
        } catch (migrationError) {
          // Two very different failures land here: the blob was not a legacy envelope at all
          // (still `undecryptable` -> recovery), or it opened and names another device
          // (`mismatch` -> fresh start). Keeping the original verdict would offer an old-PIN
          // recovery for an identity no PIN can repair.
          cause = this.classifyStateLoadFailure(migrationError);
          console.warn(
            `[MLS] Legacy migration did not yield a usable state (${cause}):`,
            String(migrationError).slice(0, 200)
          );
        }
      }

      // ONE DECISION FOR BOTH PLATFORMS (`recoveryOfStateLoadFailure`): anything no PIN can open
      // is rotated; a PIN rotated elsewhere pauses under `noFreshStart`; and a cause that proves
      // nothing about the bytes - `unknown`, or an empty keystore (a cancelled or refused sheet, a
      // wiped entry: the PIN modal is the answer) - NEVER rotates, whatever the caller passed.
      const recovery = migrated
        ? 'recovered'
        : recoveryOfStateLoadFailure(cause, savedStateExists, opts?.noFreshStart === true);
      if (recovery === 'recovered') {
        // State recovered in place: keep the device identity and fall through to the normal
        // post-init steps.
      } else if (recovery === 'pause') {
        throw new SavedStateUnopenedError(
          cause === 'rotated' || cause === 'undecryptable' || cause === 'unreadable_now'
            ? cause
            : 'unknown',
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
            : `loaded state unusable (${cause}): ${String(e).slice(0, 200)}`
        );
      } else {
        throw e;
      }
    }

    // Write mls.bin immediately after init so the FCM service can decrypt
    // even if no message has been processed yet (saveState not yet called).
    //
    // IT IS TIMED THOUGH NOTHING AWAITS IT, AND THAT IS THE POINT. This writes the whole snapshot -
    // `saveState`'s own docblock records 2.0 s of a 3.7 s phone measurement for writing it twice -
    // and it is started here while `lister_groupes` below IS awaited. If the native side serialises
    // these calls, the awaited one queues behind this write and the boot pays for it without any
    // line saying so. A span that is still open at `MLS ready` reports exactly that.
    // THROUGH `persistCheckpoint`, never a bare `persistState`: the hand-off's close, the ledger staging
    // and the row holds apply to every write of `mls.bin` (the rotation above does the same).
    const savePromise = timeBootSpan('mls-save-state', this.persistCheckpoint()).catch(
      (e: unknown) => {
        if (isCheckpointDeferredByHandOff(e)) {
          // A leave during the login handed the state off: expected, owed, and written at the return.
          console.info(
            '[MLS][Tauri] the checkpoint right after init is deferred by the hand-off - owed after the return'
          );
          return;
        }
        console.warn('[MLS][Tauri] the checkpoint written right after init failed:', String(e));
      }
    );

    // Save the session context the native background side reads (Android FCM service, iOS NSE;
    // no-op on desktop). Must run AFTER saveState writes mls.bin (C3: race condition fix).
    //
    // WRITTEN ON EVERY SIGN-IN, BIOMETRIC ONE INCLUDED (2026-11-07). It used to be skipped when
    // `deviceKeyB64` was empty (C5: an empty key would have overwritten the keystore entry the
    // biometric login had just read). But a sign-out strips push_context.json to its identity keys
    // - no `baseUrl` - so a phone that signed out and back in by fingerprint kept the stripped file,
    // and every push since was a generic banner until a PIN sign-in. The native command now takes
    // the key as OPTIONAL: `null` writes the session's file and leaves the keystore entry alone.
    this.storeSessionPushContext(savePromise, deviceKeyB64, userId, 'init', signOutsAtStart);

    // Populate the local groups cache from Rust after init. AWAITED, so it is on the boot's
    // critical path in a way the write above is not - which is the whole reason both carry a clock.
    beginBootSpan('mls-list-groups');
    try {
      const groups = await this.syncGroupCachesFromNative();
      endBootSpan('mls-list-groups', { groups });
    } catch (e) {
      endBootSpan('mls-list-groups', { failed: true });
      // Non-blocking: cache stays empty, GroupAlreadyExists fallback will handle it.
      console.error('[MLS][Tauri] listing the held groups at start-up failed:', String(e));
    }
  }

  /**
   * Rebuilds BOTH caches of the native manager - the groups it holds and the epoch of each - from
   * the manager itself, as one fact.
   *
   * THE EPOCH CACHE WAS NEVER FILLED HERE, and `getEpoch` answers 0 for a group it has no entry for.
   * So after every cold start, every group held whose drain carried no frame read as epoch 0 - and
   * a key group the server had at 56 then looked 56 epochs BEHIND. `verifyDistributionEpoch` asked
   * the commit log from epoch 0, the replay broke on the first commit (epoch 0, against a tree at
   * 56), the gap stayed armed - so `distributionEpochFor` refused every seal - and 45 s later the
   * sync watchdog forgot the tree and external-joined again, one burst per device across all its
   * key groups. Production 2026-10-09: 449 re-joins in six days, 378 from native apps, each at the
   * head of a log whose previous commit was the same device's own join.
   *
   * IT WRITES INTO THE LIVE CACHES, NEVER SWAPS THEM. Commits, merges, joins, Welcomes and forgets
   * keep landing while it awaits, so every write is guarded by {@link _cacheStamp}: a group created,
   * joined or forgotten after the listing started keeps what that call wrote, and an epoch read by a
   * later-started refresh is never lowered by this function's older reading.
   *
   * @returns how many groups the manager holds
   */
  private async syncGroupCachesFromNative(): Promise<number> {
    const listStamp = this.nextCacheStamp();
    const groups = await this.native<string[]>('lister_groupes');
    const listed = new Set(groups);
    // A group some call started on after the listing did (created, joined, refreshed or forgotten)
    // carries a newer fact than this listing - it is left to that call, listed or not.
    const settled = groups.filter((groupId) => this.untouchedSince(groupId, listStamp));
    for (const groupId of settled) this._knownGroups.add(groupId);
    this._groupsListed = true;
    for (const groupId of new Set([...this._knownGroups, ...this._epochByGroupId.keys()])) {
      if (listed.has(groupId) || !this.untouchedSince(groupId, listStamp)) continue;
      this._knownGroups.delete(groupId);
      this._epochByGroupId.delete(groupId);
      this._cacheStamp.set(groupId, listStamp);
    }
    // Each reading takes its own stamp NOW, before its read, and lands as it resolves.
    await Promise.all(
      settled.map((groupId) => this.readEpochIntoCache(groupId, this.nextCacheStamp(groupId)))
    );
    console.log(
      `[MLS][Tauri] group caches rebuilt from the native manager - ${groups.length} group(s)`
    );
    return groups.length;
  }

  /**
   * THE GROUP CACHES FOLLOW A STATE OPENED BY THE RECOVERY. `openLocalStateWithKey` marks the client
   * initialised, so the login after a PIN recovery skips `_initImpl` - and with it the listing that
   * fills {@link _knownGroups}. iPhone 12, `1.2.9-alpha.2`, 2026-10-15: the native manager held the
   * group while `getLocalGroups()` answered nothing, so the restore reported "0/1 ... missing" (a
   * banner for nothing lost), demoted the conversation to pending, and the re-add's external join
   * failed with "already present locally" - until the next cold start listed it.
   */
  protected override async afterStateOpened(): Promise<void> {
    let groups: number;
    try {
      groups = await this.syncGroupCachesFromNative();
    } catch (e) {
      // REFUSED, NOT LOGGED AND RUN ON: a login over an unlisted cache is the whole cascade above.
      throw new LocalStateNotReadyError(e);
    }
    console.log(`[MLS][Tauri] state opened by the recovery - ${groups} group(s) listed`);
  }

  /** See {@link BaseMlsService.heldGroupsKnown}: true once the native manager's groups were listed. */
  override heldGroupsKnown(): boolean {
    return this._groupsListed;
  }

  /** Tauri-native `invoke` wrapper - calls `creer_groupe` in Rust and updates the local known-groups cache. */
  protected async createGroupImpl(groupId: string, kind?: ConversationKindSpec): Promise<void> {
    await this.native('creer_groupe', { groupId, kindParts: kind ? kindToParts(kind) : null });
    this.dropListedForgetOfInstalledGroup(groupId);
    this._knownGroups.add(groupId);
    await this.refreshEpochCache(groupId);
  }

  /**
   * Native {@link persistState} writes `mls.bin` before it returns, so the checkpoint is that one
   * call. Handing its bytes back to `save_mls_state` would write the same file twice - 2.0 s of the
   * 3.7 s measured on the phone, nearly all of it marshalling the snapshot as a JS `number[]`. That
   * second write went in 2026-08-14; the marshalling it blamed only went when the command stopped
   * returning the blob at all.
   */
  protected async writeCheckpoint(
    deviceKeyB64: string,
    _latch: MlsStateWriteLatch,
    ledgers?: StateLedgerChanges
  ): Promise<void> {
    await this.persistState(deviceKeyB64, ledgers);
  }

  /** The ledgers the opened native state carries (`mls-core/src/app_ledgers.rs`). */
  protected async readStateLedgers(): Promise<Record<string, string>> {
    return this.native<Record<string, string>>('lire_ledgers_mls');
  }

  /**
   * Native `invoke` wrapper - burns `count` send generations in one crossing.
   *
   * ONE invoke for the whole burn rather than one per generation: each crossing marshals a
   * ciphertext that is thrown away, and the burn exists precisely because this platform's checkpoint
   * is too expensive to await.
   */
  protected async skipSendGenerations(groupId: string, count: number): Promise<number> {
    return this.native<number>('skip_send_generations', { groupId, count });
  }

  /**
   * Encrypts and writes `mls.bin`, and returns the number of bytes written.
   *
   * IT IS NOT CALLED `saveState`, AND THE RENAME IS THE FIX. `saveState` is web's word: there the
   * bytes ARE the persistence, because the caller still has to hand them to IndexedDB. Native had
   * inherited the same signature through {@link IMlsService}, so `sauvegarder_mls_et_persister`
   * returned the whole snapshot and Tauri marshalled it as a JSON array of one number per byte -
   * ~7.8 million integers across the bridge, then a `Uint8Array.from` over all of them, on every
   * checkpoint and once more on the awaited boot path. **All four native call sites discarded the
   * result**, and the docblock on {@link writeCheckpoint} had named that exact cost since
   * 2026-08-14 while still paying it: the fix that day removed the duplicate WRITE and left the
   * marshalling, because it never changed what the command returns.
   *
   * A length, by contrast, is eight bytes and answers the one question a caller can have about a
   * write it did not perform itself.
   */
  async persistState(deviceKeyB64: string, ledgers?: StateLedgerChanges): Promise<number> {
    await this.awaitRustMutations();
    // ONE invoke for encrypt + write: the JS side never sees the blob, which is the point. The
    // ledgers ride the same invoke and are applied to the manager before its export
    // (`stateLedgers.ts`), so they reach `mls.bin` in the write that holds their ratchets.
    return this.native<number>('sauvegarder_mls_et_persister', {
      deviceKeyB64,
      ledgers: ledgers ?? null,
    });
  }

  /**
   * C2: reloads `mls.bin` from disk into the warm in-memory engine. Called on resume (mobile)
   * BEFORE the WS resumes processing: while backgrounded, a native engine (Welcome/send) may
   * have advanced `mls.bin`; without this the warm state is stale and its next save would clobber
   * that advance (lost-update -> SecretReuse). The native command also marks the foreground
   * active first, so background engines stop writing before it reads, and refuses any reload
   * that would regress a live group's epoch.
   *
   * A FAILURE IS CLASSIFIED AT ITS THROW, AND NEVER SWALLOWED (review of #4249). Until then every
   * failure but a vacant slot was logged and resolved, so the resume carried on over a warm state the
   * background engines may have overtaken. Now: a missing device key (once the native cache has been
   * asked for it) and a saved state this key cannot open (`MLS_RELOAD_UNREADABLE`) cannot pass by
   * retrying - reported to `reportMlsSessionLost`, the session reopens at the PIN gate, and this
   * rejects with {@link MlsSessionVacantError}; anything else rejects with
   * {@link MlsReloadFailedError}, and the resume stops with the hand-off still held, owed again.
   * Only a reload that answered ends the hand-off ({@link releaseHandOff}).
   *
   * THE REFUSAL IS DECIDED IN RUST, UNDER THE MANAGER LOCK, AND THIS METHOD ONLY ACTS ON IT.
   * `reload_is_monotonic` grades group EPOCHS, and what a send or a decrypted frame moves is a
   * GENERATION inside one epoch: a snapshot a few messages old is accepted, the live ratchet goes
   * back, a frame already read decrypts a second time (measured on the Mi 9T 2026-09-08, gen 45/46
   * re-derived 112 ms after a reload) and the next send re-issues a spent generation. The guard
   * that stood here counted SENDS in the WebView, so a RECEIVE moved nothing it could see, and
   * even a send landing between its check and the native swap was overwritten. The live manager
   * itself knows whether it is ahead of the file (`MlsManager::has_unsaved_ratchet_advance`), and
   * asking it inside the lock the swap holds leaves no interleaving to reconcile afterwards.
   *
   * `live-ahead` OBLIGES US to persist the live state: that is what makes the NEXT resume safe and
   * the only ordering under which a background engine starting later reads a state that is not
   * already behind. It is written THROUGH {@link persistCheckpoint} - rows before ratchet, and the
   * ledgers in the same write - once the hand-off is released. Web keeps its own counter (`installUnlessOvertaken`) because its swap runs
   * off-thread; the two stay separate for that reason, not for lack of a shared one.
   */
  override async reloadStateFromDisk(): Promise<void> {
    if (!this._deviceKeyB64) {
      // Biometric mode holds no key in the WebView: the native cache is asked first.
      const resolved = await this.resolveSessionDeviceKey().catch((e: unknown) => {
        throw new MlsReloadFailedError(e);
      });
      if (!resolved) {
        reportMlsSessionLost('resume found no device key');
        throw new MlsSessionVacantError(new Error('no device key in this session'));
      }
    }
    // THE INDEX GOES BEFORE THE SWAP: a send racing the reload re-reads the state (or is refused by
    // it natively) instead of trusting an index of the state being replaced.
    this.forgetUnresolvedIndex();
    try {
      const outcome = await this.native<ReloadOutcome>('recharger_mls_au_resume', {
        userId: this.userId,
        deviceId: this.deviceId,
        deviceKeyB64: this._deviceKeyB64,
      });
      // THE PAGE OWNS THE STATE AGAIN from here: the listed forgets go in before anything reads it.
      this.markHandOffAnswered();
      await this.applyPendingForgets();
      if (outcome === 'reloaded') {
        // The installed manager may be AHEAD of the live one (a background engine advanced the
        // file), so the epochs are re-read with the groups - a stale-low epoch reads as "behind".
        await this.syncGroupCachesFromNative();
        // The installed state may hold commits no page noted: each held group's memoised tree read is
        // stale, so each is noted (the epoch key of the memo is the second witness).
        for (const held of this.getLocalGroups()) {
          this.environment.groupTreeChanged(held, 'a state reload on resume');
        }
        console.log('[MLS][Tauri] mls.bin reloaded on resume (C2) - group cache refreshed.');
        // The installed state may hold a commit a background engine staged and could not settle (a
        // background Welcome whose answer it never read): settled like this session's own.
        this.settleAfterStateReplaced();
      } else if (outcome === 'live-ahead') {
        // AFTER A HAND-OFF THIS IS AN ACCUSATION, NOT A SKIP: every MLS operation was parked from the
        // leave's export to this reload (`holdForHandOff`), so an advance here came through a path
        // the hand-off does not gate - and the persist below erases whatever the background engines
        // did meanwhile. Without a hand-off (none was taken) it is the known skip.
        const line =
          '[MLS][Tauri] Resume reload SKIPPED: the live manager holds a send or a decrypted frame that mls.bin does not - reloading would put the ratchet back. Persisting the live state instead.';
        if (this.isHandedOff) {
          console.error(
            `${line} The state was handed off at the leave, so an UNGATED path advanced the ratchet after its export.`
          );
        } else console.warn(line);
        // THE HAND-OFF ENDS FIRST, THEN THE LIVE STATE IS WRITTEN AS A CHECKPOINT (review of #3851).
        // It used to be a bare `persistState`, outside both holds of rows before ratchet: it waited
        // neither for a frame between its decrypt and its row (`RowsOwedLedger`) nor stored the
        // buffered rows first, so it could make durable an advance whose row was only in memory -
        // and it staged no ledger, so the advance landed without its seen marks (a re-accusation at
        // the next cold start). `persistCheckpoint` takes both holds in their order and stages the
        // ledgers in the same write. Released BEFORE it, because a row mark could otherwise wait on
        // an operation the hand-off parks while the checkpoint waits on that mark: the reload has
        // answered, so the parked work runs against the live state, and the checkpoint takes it too.
        this.releaseHandOff(`resume reload: ${outcome}`);
        // The persist below covers whatever was owed.
        const owedStamp = this.checkpointOwedStamp();
        await this.persistCheckpoint()
          .then(() => {
            if (owedStamp !== null) this.clearCheckpointOwed(owedStamp);
          })
          .catch((e) => {
            // REFUSED KEEPS ITS MEANING: a refusal at `rows` leaves the file behind the frames whose
            // rows are not stored, which the server still lists - the next checkpoint writes the rest.
            // That refusal was said at ERROR where it was decided (`holdRowsForExport`): one line.
            if (e instanceof MlsCheckpointNotWrittenError && e.step === 'rows') {
              console.info(
                '[MLS][Tauri] The live state after a skipped reload is not written yet: its rows come first (said above)'
              );
              return;
            }
            // A STALE REFUSAL WAS SAID ONCE ALREADY, at ERROR, where it was classified
            // (`classifyStaleRefusal`) and natively: one line per event.
            if (e instanceof MlsStateStaleError) {
              console.info(
                '[MLS][Tauri] The live state after a skipped reload was refused as stale (said above): the re-read of that refusal answers it'
              );
              return;
            }
            console.error(
              '[MLS][Tauri] Persist of the live state after a skipped reload failed:',
              e
            );
          });
        return;
      } else {
        console.log(`[MLS][Tauri] Resume reload not applied (${outcome}) - live state kept.`);
      }
      // The reload answered: the state the background engines left is the current one.
      this.releaseHandOff(`resume reload: ${outcome}`);
      // A checkpoint refused during the absence, or owed by a listed forget, is written now.
      this.settleOwedCheckpoint();
    } catch (e) {
      if (isMlsManagerAbsent(e)) {
        // NO NATIVE SESSION UNDER A RESUMING ONE: a teardown ran (a sign-out, a failed install or
        // rotation) and a resume reload never installs a manager. Carrying on would leave a session
        // on screen whose every MLS command fails, so it is reported - the shell ends it on this
        // device and reopens it at the PIN gate (`mlsSessionLoss.ts` says why that and not a re-init
        // or a sign-out) - and the resume sequence is told to stop.
        reportMlsSessionLost('resume found no native session');
        throw new MlsSessionVacantError(e);
      }
      if (isMlsReloadUnreadable(e)) {
        // The saved state does not open with this session's key: no retry changes that.
        reportMlsSessionLost('resume could not open the saved state');
        throw new MlsSessionVacantError(e);
      }
      console.error('[MLS][Tauri] reloadStateFromDisk failed - the resume stops and is owed:', e);
      throw new MlsReloadFailedError(e);
    }
  }

  /**
   * Reads back the at-rest key `initialiser_mls` cached natively for this session.
   *
   * Biometric mode calls {@link invokeInit} with an empty string, so `_deviceKeyB64` stays empty
   * and the frontend holds no key - yet the frontend is the only layer that encrypts locally
   * stored messages. Rust resolved it from the keystore behind the one BiometricPrompt of the
   * login and cached it, so this costs no second prompt.
   *
   * Also fills `_deviceKeyB64` when it is empty: {@link reloadStateFromDisk} skips on a missing
   * key, and skipping it on every resume is how a background engine's advance to `mls.bin` gets
   * clobbered by the next save (lost-update -> SecretReuse).
   */
  override async resolveSessionDeviceKey(): Promise<string | null> {
    const keyB64 = await this.native<string | null>('recuperer_cle_session_mls');
    if (!keyB64) return null;
    if (!this._deviceKeyB64) this._deviceKeyB64 = keyB64;
    return keyB64;
  }

  /**
   * The account `mls.bin` was last opened for, `null` when none is recorded (`mls_state_owner`).
   *
   * Asked only once a load has FAILED, so a sign-in that opens its state pays nothing for it. A
   * missing record answers `null`; a record that exists and could not be READ rejects (round 5 of the
   * review of #2919), and so does the bridge failing - either propagates, because read as "no owner"
   * it would hand the gate a reset that may delete another account's state.
   */
  private async savedStateOwner(): Promise<string | null> {
    return (await this.native<string | null>('mls_state_owner')) ?? null;
  }

  /** Native decrypt + client init for a given device key/state; throws on wrong key (no fresh-start). */
  protected async loadStateWithKey(
    deviceKeyB64: string,
    state?: Uint8Array,
    stateOnDisk?: boolean,
    unattendedKeyRead?: boolean
  ): Promise<void> {
    this._groupsListed = false;
    await this.invokeInit(deviceKeyB64, state, undefined, stateOnDisk, unattendedKeyRead);
  }

  /**
   * See {@link BaseMlsService.loadFreshStateReplacingUnopened}: the native fresh start says it
   * replaces the slot's state, the one fresh start `initialiser_mls` lets over a saved state.
   */
  protected override async loadFreshStateReplacingUnopened(deviceKeyB64: string): Promise<void> {
    this._groupsListed = false;
    await this.invokeInit(deviceKeyB64, undefined, undefined, false, undefined, true);
  }

  /**
   * Single `initialiser_mls` call site.
   *
   * `legacyPin` is only ever set on the migration retry from {@link _initImpl}: with it, the Rust
   * side may fall back to the pre-v0.11.0 Argon2id envelope, re-seal `mls.bin` under
   * `deviceKeyB64` and persist it. {@link loadStateWithKey} must stay free of it so probing a
   * candidate key (openLocalStateWithKey) cannot rewrite the stored snapshot as a side effect.
   *
   * `biometricPrompt` is sent unconditionally, even though only biometric mode (empty
   * `deviceKeyB64`) raises a sheet: this is the one command that can carry it, because the native
   * keystore plugin cannot resolve a locale of its own.
   *
   * `unattendedKeyRead` is the biometric cadence's "skip the sheet" - see {@link MlsInitOptions}.
   */
  private async invokeInit(
    deviceKeyB64: string,
    state?: Uint8Array,
    legacyPin?: string,
    stateOnDisk?: boolean,
    unattendedKeyRead?: boolean,
    replacesUnopenedState?: boolean
  ): Promise<void> {
    return queueNativeInit(() =>
      this.invokeInitQueued(
        deviceKeyB64,
        state,
        legacyPin,
        stateOnDisk,
        unattendedKeyRead,
        replacesUnopenedState
      )
    );
  }

  /** {@link invokeInit}'s body, run on {@link queueNativeInit}. */
  private async invokeInitQueued(
    deviceKeyB64: string,
    state?: Uint8Array,
    legacyPin?: string,
    stateOnDisk?: boolean,
    unattendedKeyRead?: boolean,
    replacesUnopenedState?: boolean
  ): Promise<void> {
    console.debug('[MLS][Tauri] initialiser_mls: queued turn reached');
    this._deviceKeyB64 = deviceKeyB64;
    // `Array.from` ON A MULTI-MEGABYTE BLOB IS THE THING TO AVOID HERE, and `stateOnDisk` is how
    // the login path avoids it: Rust reads `mls.bin` itself and nothing is serialised. What is left
    // is the two callers that genuinely hold bytes the native side could not have read - the
    // pre-v0.11.0 migration retry and a probe of a candidate key - and they are one-off flows.
    const encryptedState = state ? Array.from(state) : null;
    try {
      await this.native('initialiser_mls', {
        userId: this.userId,
        deviceId: this.deviceId,
        deviceKeyB64,
        encryptedState,
        opts: {
          legacyPin: legacyPin ?? null,
          biometricPrompt: keystoreUnlockPrompt(),
          stateOnDisk: stateOnDisk === true,
          unattendedKeyRead: unattendedKeyRead === true,
          replacesUnopenedState: replacesUnopenedState === true,
        },
      });
    } catch (e) {
      // A FAILED INSTALL LEAVES NO SESSION BEHIND: the native install guard ends exactly the
      // session ITS selection claimed, on every exit that did not install - and nothing when it was
      // refused before claiming one. THIS SERVICE ends nothing more here (round 4 of the review of
      // #2919): an unclaimed end at this point ran inside every failed attempt, the legacy-migration
      // retry's included. The LOGIN, once it has failed as a whole, still ends the process session
      // unclaimed (`mlsHolder` `client reset`) - deliberately: that is what clears a manager an
      // orphaned sign-in of a reloaded page installed, and an attempt whose session that end
      // supersedes writes nothing into the slot (round 5). The install's own error propagates, typed
      // HERE at the invoke boundary: the
      // command rejects with `{ code, message }` (`StateLoadRefusal`), so `classifyStateLoadFailure`
      // and the login read a TYPE, never the message. No older string shape is understood: the app
      // embeds this frontend, so the native half that answers is always the one built with it.
      throw mlsStateLoadErrorOf(e);
    }
  }

  /**
   * See {@link BaseMlsService.pointUnattendedUnlockAt}: the keystore entry biometric unlock and the
   * background push read, rewritten with the new key and AWAITED - unlike the refresh inside
   * {@link changeDeviceKeyImpl}, because here the order is the point. A refusal propagates: the
   * caller must not move any data while an unattended unlock still opens the old state.
   *
   * A REFUSED WRITE DELETES THE ENTRY BEFORE IT PROPAGATES. A refusal that came before the native
   * side's own deletes (a malformed key, a platform that throws first) would leave the OLD key in
   * the keystore, and with biometric unlock on that is a silent login on the old PIN, skipping the
   * server check. With no entry, the next launch asks for the PIN; the biometric flag is left as the
   * user set it, and the next PIN login writes the entry back (`store_push_context`).
   */
  override async pointUnattendedUnlockAt(newDeviceKeyB64: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    // PARKED BEFORE THE KEY MOVES: the keystore key is what a background engine opens the state with, so
    // a change that started here and was handed off half way would leave the engines a state they cannot
    // open (`SendProspect::Never`: a queued send is given up). Once it HAS moved, the re-seal finishes
    // through the hold ({@link BaseMlsService.keystoreMovedAwaitingReseal}).
    await this.parkWhileHandedOff('keystore key move');
    try {
      await this.native('actualiser_cle_keystore_avec_devicekey', {
        deviceKeyB64: newDeviceKeyB64,
        userId: this.userId,
        deviceId: this.deviceId,
      });
    } catch (e) {
      // Through the at-rest guard: an entry holding a phone's hardware-held key is never deleted
      // here (its account's marker refuses it) - the change moved no data, and that key still opens it.
      console.error('[MLS][Tauri] Keystore refused the new device key - deleting its entry:', e);
      await this.native(DELETE_DEVICE_KEY_COMMAND, {
        alias: keystoreAlias(this.userId, this.deviceId),
      }).catch((d) =>
        console.error('[MLS][Tauri] Deleting the keystore entry after a refusal failed too:', d)
      );
      throw e;
    }
    this.keystoreMovedAwaitingReseal = true;
    console.log('[MLS][Tauri] Keystore now holds the new device key (unattended unlock moved).');
    return true;
  }

  protected async changeDeviceKeyImpl(
    newDeviceKeyB64: string,
    _latch: MlsStateWriteLatch,
    ledgers?: StateLedgerChanges
  ): Promise<void> {
    // The ledgers ride the same command, applied before its export (`stateLedgers.ts`).
    await this.persistState(newDeviceKeyB64, ledgers);
    // MOVED ONLY ONCE THE RE-SEAL LANDED (review of #4375): set before it, a rejected write left this
    // field on the new key while the disk, the vault and the checkpoint key stayed on the old one,
    // and the next key-package forget sealed `mls.bin` under a key nothing could open at the resume.
    this._deviceKeyB64 = newDeviceKeyB64;

    // Always regenerate the keystore key for background push, regardless of the biometric flag.
    // The keystore key is required for FCM decryption even without biometrics.
    if (isTauriRuntime()) {
      this.native('actualiser_cle_keystore_avec_devicekey', {
        deviceKeyB64: newDeviceKeyB64,
        userId: this.userId,
        deviceId: this.deviceId,
      }).catch((e) =>
        console.warn('[MLS][Tauri] Keystore key refresh after device key change failed:', e)
      );
    }

    // Refresh the native push context so background FCM decryption uses the
    // updated keystore key.
    this.storeSessionPushContext(
      Promise.resolve(),
      newDeviceKeyB64,
      this.userId,
      'device key change',
      signOutGeneration()
    );

    console.log('[MLS][Tauri] Device key changed - state re-encrypted and persisted.');
  }

  /**
   * Writes this session's `push_context.json` (and, with a key, its keystore entry) once `after`
   * settles - the ONE call site of `store_push_context`, fire-and-forget.
   *
   * FENCED ON THE SIGN-OUT GENERATION. The write waits on `after` (the `mls.bin` save at init) and
   * on a token, and a sign-out can land in between: `end_push_registration` strips the file, then
   * this late write put `baseUrl` and the bearer back for the account that left - and every native
   * reader but the FCM service (which honours the signed-out mark) acted for it again. An account
   * switch inside the same window would have written A's ids with B's token. So the caller hands
   * the generation it captured BEFORE its first await, and a write it no longer matches is dropped,
   * with a line.
   *
   * `deviceKeyB64` empty means a biometric session: `null` goes to the native side, which then
   * leaves the keystore entry alone and writes the file only.
   */
  private storeSessionPushContext(
    after: Promise<unknown>,
    deviceKeyB64: string,
    userId: string,
    site: string,
    generation: number
  ): void {
    void after
      .then(() => getToken())
      .then(async (pushToken: string) => {
        if (signOutGeneration() !== generation) {
          console.log(
            `[MLS][Tauri] push_context write after ${site} dropped - a sign-out began since it was asked`
          );
          return;
        }
        // What a previous account's notifications handed the system goes BEFORE this context
        // exists: it is the proof the iPhone's extension donates on (review of #3938).
        await honourOwedNotificationErase(`before the push context after ${site}`);
        if (signOutGeneration() !== generation) {
          console.log(
            `[MLS][Tauri] push_context write after ${site} dropped - a sign-out began since it was asked`
          );
          return;
        }
        return this.native('store_push_context', {
          deviceKeyB64: deviceKeyB64.length > 0 ? deviceKeyB64 : null,
          userId,
          deviceId: this.deviceId,
          baseUrl: this.historyUrl,
          pushToken,
          // Restated because this call REPLACES push_context.json - see set_push_context_locale.
          locale: getLocale(),
        });
      })
      // EVERY SWALLOWED BRANCH LOGS. This chain is gated on a network round-trip and a
      // keystore write, and it silently carried the device-identity backup until that backup
      // became `store_device_identity`'s own job - months of drift with nothing in any log.
      // `String(e)`: the class names the cause (`TransportFailureError` on an offline start,
      // when no token exists), and the stack of a known throw is a dozen lines that say nothing.
      // A failure with no ANSWER (an offline start: no token can be minted) is kept for the reconnect;
      // any other failure is a defect and is not retried, it accuses here.
      .catch((e) => {
        console.warn(`[MLS][Tauri] push_context write after ${site} failed: ${String(e)}`);
        if (isTransportFailure(e)) {
          this.retryPushContextAtReconnect(deviceKeyB64, userId, site, generation);
        }
      });
  }

  /** The reconnect listener of a push context owed after an offline start, if one is armed. */
  private stopPushContextRetry: (() => void) | null = null;

  /**
   * Owes the push context to the next reconnect, ONCE per armed listener (a second failure while one
   * waits arms nothing). The retry writes only if nothing changed since the failed write: the same
   * account, the same sign-out generation and the SAME device key - a key rotated meanwhile has
   * its own write (`device key change`), and replaying the older key would put a stale entry in the
   * keystore. Any of the three differing drops the retry with a line.
   */
  private retryPushContextAtReconnect(
    deviceKeyB64: string,
    userId: string,
    site: string,
    generation: number
  ): void {
    if (this.stopPushContextRetry) {
      console.debug(`[MLS][Tauri] push_context retry after ${site}: one is already armed`);
      return;
    }
    console.log(`[MLS][Tauri] push_context after ${site} owed to the next reconnect`);
    const stop = connectivity.onReconnect(() => {
      stop();
      this.stopPushContextRetry = null;
      if (
        signOutGeneration() !== generation ||
        this.userId !== userId ||
        // An empty key is a biometric session (the native side keeps its entry): nothing to compare.
        (deviceKeyB64.length > 0 && this._deviceKeyB64 !== deviceKeyB64)
      ) {
        console.log(
          `[MLS][Tauri] push_context retry after ${site} dropped - the session or its device key changed`
        );
        return;
      }
      console.log(`[MLS][Tauri] push_context retry after ${site}: the link is back`);
      this.storeSessionPushContext(
        Promise.resolve(),
        deviceKeyB64,
        userId,
        `${site} (reconnect)`,
        generation
      );
    });
    this.stopPushContextRetry = stop;
  }

  /** Tauri-native `invoke` wrapper - calls `generer_key_packages_et_persister`, replenishes the OTKP pool to 50, saves state, then publishes to the delivery service. */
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
    console.log(
      `[MLS][Tauri] generateKeyPackage native batch path needed=${needed}${counted ? '' : ' (no count - fallback only)'}`
    );
    const dated = (kp: NativeDatedKeyPackage): DatedKeyPackage => ({
      bytes: Uint8Array.from(kp.public),
      notAfterSecs: kp.notAfterSecs,
    });

    // A ROUND THAT MINTS NOTHING OWES THE DISK NOTHING, AND THAT IS THE ORDINARY ROUND - decided here,
    // BEFORE the checkpoint, as the web round decides it (`heldLastResortKeyPackage`): a full pool and
    // a held last-resort with half its lifetime left mint nothing, so the state would be written for
    // no change. The package republished is on disk because a mint whose write failed takes back what
    // it minted (`mint_and_checkpoint`, review of #4461): a last-resort the live manager holds was
    // written by the round that minted it.
    if (needed === 0) {
      const held = await this.native<NativeDatedKeyPackage | null>('last_resort_tenu');
      if (held) {
        console.log(
          counted
            ? '[MLS][Tauri] key package round: pool full and last-resort valid - nothing to mint'
            : '[MLS][Tauri] key package round: no count, last-resort valid - only the fallback is republished'
        );
        const fallback = dated(held);
        await this.publishKeyPackage(fallback);
        return fallback;
      }
    }

    // THE MINT IS A CHECKPOINT (`checkpointWithChange`): one native command mints, applies the staged
    // ledgers and writes `mls.bin` under one manager lock, behind both rows-before-ratchet holds. Until
    // 2026-12-05 it exported outside them, so its write could make durable the advance of a frame
    // whose row was only in memory, and the advances it wrote carried none of their seen marks - a
    // cold start after it re-accused frames already read (TAB-3b). The key is read INSIDE the turn:
    // the caller's may be one a re-seal is moving away from.
    let nativeBatch: NativeKeyPackageBatchResult;
    try {
      nativeBatch = await this.checkpointWithChange('key-package mint', async (ledgers) => {
        await this.awaitRustMutations();
        const keyAtWrite = this._deviceKeyB64;
        // Only a key that MOVED is said: biometric mode asks with '' and seals under the session key.
        if (deviceKeyB64 && keyAtWrite !== deviceKeyB64) {
          console.log(
            '[MLS][Tauri] generateKeyPackage: the key changed since the round was asked - sealing under the current one'
          );
        }
        return this.native<NativeKeyPackageBatchResult>('generer_key_packages_et_persister', {
          deviceKeyB64: keyAtWrite,
          count: needed,
          ledgers: ledgers ?? null,
        });
      });
    } catch (e) {
      // CLASSIFIED AT THE THROW (re-review of #4461): only a checkpoint that failed at its export,
      // seal or write is a state that could not be written - the native mint took back what it minted
      // (`mint_and_checkpoint`). A refusal before it keeps its own type and line: rows not stored yet
      // (`MlsCheckpointNotWrittenError('rows')`, transient), no manager, no key, a mint that failed.
      throw isMlsStateNotWritten(e) || e instanceof MlsStateStaleError
        ? new KeyPackageRoundNotWrittenError(e)
        : e;
    }
    const fallback = dated(nativeBatch.fallback);
    const poolPackages = nativeBatch.pool_packages.map(dated);

    // The fallback (always refreshed on connection), then the pool; a pool never sent is forgotten.
    await this.publishMintedRound(fallback, poolPackages);

    return fallback;
  }

  /** Tauri-native `invoke` wrapper - checks via `key_package_a_clef_privee` that we hold the KeyPackage's private key. */
  protected async keyPackageHasPrivate(keyPackageBytes: Uint8Array): Promise<boolean> {
    return this.native<boolean>('key_package_a_clef_privee', {
      keyPackageBytes: Array.from(keyPackageBytes),
    });
  }

  /** Tauri-native `invoke` wrapper - whether a public KeyPackage lists the conversation-kind type. */
  protected async keyPackageListsConversationKind(keyPackageBytes: Uint8Array): Promise<boolean> {
    return this.native<boolean>('key_package_annonce_le_type_de_conversation', {
      keyPackageBytes: Array.from(keyPackageBytes),
    });
  }

  /**
   * Tauri-native `invoke` wrapper - drops the private bundles the server reported purging.
   *
   * The device key goes with it because the native side PERSISTS: a reclaim that is not written
   * back to `mls.bin` is reclaimed again next session and never shrinks the file the whole
   * measurement was taken on.
   */
  protected async forgetKeyPackages(publicKeyPackages: Uint8Array[]): Promise<number> {
    // A CHECKPOINT, like the mint (see `generateKeyPackageImpl`): the forget and its write are one
    // native command, behind both holds and with the staged ledgers, the key read inside the turn.
    return this.checkpointWithChange('key-package forget', async (ledgers) => {
      await this.awaitRustMutations();
      return this.native<number>('oublier_key_packages', {
        deviceKeyB64: this._deviceKeyB64,
        keyPackages: publicKeyPackages.map((kp) => Array.from(kp)),
        ledgers: ledgers ?? null,
      });
    });
  }

  /**
   * Tauri-native `invoke` wrapper - stages an Add commit WITHOUT merging via `ajouter_membres_bulk`
   * (all key packages in one OpenMLS commit, one shared Welcome). Returns
   * (commit, welcome?, addedIndices, skipped, groupInfo) - the last being the base for the epoch
   * the commit creates. `addedIndices` are positions in `keyPackages`
   * actually included - entries skipped (invalid, or already a member) are omitted rather than
   * collapsing to a bare count. `skipped` is `{ index, reason }` per INVALID/undeserializable
   * KeyPackage, the reason typed in Rust (not the already-member dedup), surfaced so the loss is not silent. [[C5]]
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
    const keyPackagesBytes = devices.map((d) => Array.from(d.keyPackage));
    const expectedIdentities = devices.map((d) => d.identity);
    const result = await this.native<
      [number[], number[] | null, number[], SkippedKeyPackage[], number[]]
    >('ajouter_membres_bulk', {
      groupId,
      keyPackagesBytes,
      expectedIdentities,
      intent: Array.from(intent),
    });
    return {
      commit: Uint8Array.from(result[0]),
      welcome: result[1] ? Uint8Array.from(result[1]) : undefined,
      addedIndices: result[2],
      skipped: result[3] ?? [],
      groupInfo: Uint8Array.from(result[4]),
    };
  }

  /** Tauri-native `invoke` wrapper - `remplacer_appareil`, staged not merged and recorded with
   *  `intent` in the same call. */
  protected async stageReplaceDevice(
    groupId: string,
    identity: string,
    keyPackage: Uint8Array,
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; welcome: Uint8Array; groupInfo: Uint8Array }> {
    const [commit, welcome, groupInfo] = await this.native<[number[], number[], number[]]>(
      'remplacer_appareil',
      { groupId, identity, keyPackage: Array.from(keyPackage), intent: Array.from(intent) }
    );
    return {
      commit: Uint8Array.from(commit),
      welcome: Uint8Array.from(welcome),
      groupInfo: Uint8Array.from(groupInfo),
    };
  }

  /**
   * `mls_state_absent`: `true` only when THIS ACCOUNT's `mls.bin` does not exist or is empty. An
   * unreadable data directory is an `Err`, which `reenrolLostState` reads as "not proven" - and
   * `mls_state_size` rejects on it too since round 4 of the review of #2919.
   */
  protected async savedStateProvenAbsent(): Promise<boolean> {
    return this.native<boolean>('mls_state_absent', { userId: this.userId });
  }

  /** Tauri-native `invoke` wrapper - `verifier_key_package`, the Rust verdict on binding and pin. */
  protected async vetKeyPackageNative(
    keyPackage: Uint8Array,
    identity: string
  ): Promise<KeyPackageVerdict> {
    return this.native<KeyPackageVerdict>('verifier_key_package', {
      keyPackage: Array.from(keyPackage),
      expectedIdentity: identity,
    });
  }

  /** Tauri-native `invoke` wrapper - `cles_signature_epinglees`, the keys as byte arrays. */
  protected async pinnedSignatureKeysNative(
    userId: string,
    deviceId: string
  ): Promise<DevicePin | null> {
    const pin = await this.native<{
      keys: number[][];
      anchored: boolean;
      reaffirmations: number;
    } | null>('cles_signature_epinglees', { userId, deviceId });
    return pin === null ? null : { ...pin, keys: pin.keys.map((k) => Uint8Array.from(k)) };
  }

  /** Tauri-native `invoke` wrapper - `epoques_departs`, the epochs as JSON numbers. */
  protected async removalEpochsNative(groupId: string, userId: string): Promise<number[]> {
    return this.native<number[]>('epoques_departs', { groupId, userId });
  }

  /** Tauri-native `invoke` wrapper - `preuves_appartenance` (`MembershipEvidence`, camelCase). */
  protected async membershipEvidenceNative(
    groupId: string,
    userId: string
  ): Promise<MembershipEvidence> {
    return this.native<MembershipEvidence>('preuves_appartenance', { groupId, userId });
  }

  /** Tauri-native `invoke` wrapper - `prendre_evenements_appareils` (`DeviceEvent`, camelCase). */
  protected async takeDeviceEventsNative(): Promise<DeviceEvent[]> {
    return this.native<DeviceEvent[]>('prendre_evenements_appareils');
  }

  /** Tauri-native `invoke` wrapper - stages a Remove commit for all devices of the given users (no merge). */
  protected async stageRemoveMembers(
    groupId: string,
    userIds: string[],
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const [commit, groupInfo] = await this.native<[number[], number[]]>('retirer_membres', {
      groupId,
      userIds,
      intent: Array.from(intent),
    });
    return { commit: Uint8Array.from(commit), groupInfo: Uint8Array.from(groupInfo) };
  }

  /** Tauri-native `invoke` wrapper - stages a Remove commit for specific device identities (no merge). */
  protected async stageRemoveMembersByDevice(
    groupId: string,
    deviceIdentities: string[],
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const [commit, groupInfo] = await this.native<[number[], number[]]>(
      'retirer_membres_par_appareil',
      {
        groupId,
        deviceIdentities,
        intent: Array.from(intent),
      }
    );
    return { commit: Uint8Array.from(commit), groupInfo: Uint8Array.from(groupInfo) };
  }

  /** Tauri-native `invoke` wrapper - stages a refresh of this device's own leaf (no merge). */
  protected async stageSelfUpdate(
    groupId: string,
    intent: Uint8Array
  ): Promise<{ commit: Uint8Array; groupInfo: Uint8Array }> {
    const [commit, groupInfo] = await this.native<[number[], number[]]>('rafraichir_feuille', {
      groupId,
      intent: Array.from(intent),
    });
    return { commit: Uint8Array.from(commit), groupInfo: Uint8Array.from(groupInfo) };
  }

  /** Tauri-native `invoke` wrapper - when this device's leaf was minted, `null` once a commit replaced it. */
  protected async ownLeafMintedAt(groupId: string): Promise<number | null> {
    return (await this.native<number | null>('date_feuille', { groupId })) ?? null;
  }

  /** Tauri-native `invoke` wrapper - this device's leaf key as hex, `null` with no own leaf. */
  protected async ownLeafKey(groupId: string): Promise<string | null> {
    const key = await this.native<number[] | null>('cle_feuille', { groupId });
    return key ? toHex(new Uint8Array(key)) : null;
  }

  /** Tauri-native `invoke` wrapper - whether this device's context is the one the served base describes. */
  protected async ownContextMatchesBase(groupId: string, groupInfo: Uint8Array): Promise<boolean> {
    return this.native<boolean>('contexte_correspond_base', {
      groupId,
      groupInfo: Array.from(groupInfo),
    });
  }

  /** Tauri-native `invoke` wrapper - see {@link BaseMlsService.pendingSubmission}. */
  protected async pendingSubmission(groupId: string): Promise<PendingSubmissionRead> {
    const res = await this.native<
      | { status: 'none' | 'unreadable' }
      | {
          status: 'recorded';
          intent: number[];
          baseEpoch: number;
          commit: number[];
          groupInfo: number[];
          welcome: number[] | null;
          addedIndices: number[];
        }
    >('soumission_en_attente', { groupId });
    if (res.status !== 'recorded') return { status: res.status };
    return {
      status: 'recorded',
      record: {
        intent: Uint8Array.from(res.intent),
        baseEpoch: res.baseEpoch,
        commit: Uint8Array.from(res.commit),
        groupInfo: Uint8Array.from(res.groupInfo),
        welcome: res.welcome ? Uint8Array.from(res.welcome) : undefined,
        addedIndices: res.addedIndices,
      },
    };
  }

  /** Tauri-native `invoke` wrapper - see {@link BaseMlsService.mergePendingCommitOwingWelcome}. */
  protected async mergePendingCommitOwingWelcome(
    groupId: string,
    recipients: string[]
  ): Promise<void> {
    await this.native('confirmer_commit_welcome_du', { groupId, recipients });
    await this.refreshEpochCache(groupId);
  }

  /** Tauri-native `invoke` wrapper - see {@link BaseMlsService.owedWelcomes}. */
  protected async owedWelcomes(): Promise<OwedWelcome[]> {
    const owed =
      await this.native<
        Array<{ groupId: string; welcome: number[]; ratchetTree: number[]; recipients: string[] }>
      >('welcomes_dus');
    return owed.map((w) => ({
      groupId: w.groupId,
      welcome: Uint8Array.from(w.welcome),
      ratchetTree: Uint8Array.from(w.ratchetTree),
      recipients: w.recipients,
    }));
  }

  /** Tauri-native `invoke` wrapper - see {@link BaseMlsService.welcomeDelivered}. */
  protected async welcomeDelivered(
    groupId: string,
    recipient: string,
    welcome: Uint8Array
  ): Promise<void> {
    await this.native('welcome_remis', { groupId, recipient, welcome: Array.from(welcome) });
  }

  /** Tauri-native `invoke` wrapper - see {@link BaseMlsService.groupsWithPendingCommit}. */
  protected async groupsWithPendingCommit(): Promise<string[]> {
    return this.native<string[]>('groupes_commit_en_attente');
  }

  /** Tauri-native `invoke` wrapper - merges the pending staged commit (server accepted) and refreshes the epoch cache. */
  protected async mergePendingCommit(groupId: string): Promise<void> {
    await this.native('confirmer_commit', { groupId });
    await this.refreshEpochCache(groupId);
  }

  /** Tauri-native `invoke` wrapper - clears the pending staged commit (server rejected, no fork). */
  protected async clearPendingCommit(groupId: string): Promise<void> {
    await this.native('annuler_commit', { groupId });
  }

  /** Tauri-native `invoke` wrapper - exports the post-merge ratchet tree for the Welcome. */
  protected async exportRatchetTree(groupId: string): Promise<Uint8Array> {
    const rt = await this.native<number[]>('exporter_ratchet_tree', { groupId });
    return new Uint8Array(rt);
  }

  /** Tauri-native `invoke` wrapper - reads the authoritative pre-merge epoch via `obtenir_epoch`. */
  protected async freshEpoch(groupId: string): Promise<number> {
    const stamp = this.nextCacheStamp(groupId);
    try {
      const epoch = await this.native<number>('obtenir_epoch', { groupId });
      if (this.cacheWriteAllowed(groupId, stamp)) {
        this._cacheStamp.set(groupId, stamp);
        this._epochByGroupId.set(groupId, epoch);
        // Held, as the manager just said - see `readEpochIntoCache`.
        this._knownGroups.add(groupId);
      }
      return epoch;
    } catch (e) {
      // The caller asked for the AUTHORITATIVE epoch and gets the cached one instead - a fallback,
      // so it accuses.
      console.error(
        `[MLS][Tauri] freshEpoch: native epoch of ${groupId.slice(0, 8)}... unreadable - answering the cached ${this.getEpoch(groupId)}:`,
        String(e)
      );
      return this.getEpoch(groupId);
    }
  }

  /** Tauri-native `invoke` wrapper - exports the self-contained GroupInfo (external-join base). */
  protected async exportGroupInfo(groupId: string): Promise<Uint8Array> {
    const gi = await this.native<number[]>('exporter_group_info', { groupId });
    return new Uint8Array(gi);
  }

  /** Tauri-native `invoke` wrapper - `mls_external_join_tree_identities`. */
  protected async externalJoinTreeIdentitiesIn(groupInfoBytes: Uint8Array): Promise<string[]> {
    return this.native<string[]>('mls_external_join_tree_identities', {
      groupInfoBytes: Array.from(groupInfoBytes),
    });
  }

  /** Tauri-native `invoke` wrapper - `mls_external_join_standing`. */
  protected async externalJoinStandingIn(
    groupInfoBytes: Uint8Array
  ): Promise<ExternalJoinStanding> {
    return parseExternalJoinStanding(
      await this.native<string>('mls_external_join_standing', {
        groupInfoBytes: Array.from(groupInfoBytes),
      })
    );
  }

  /** Tauri-native `invoke` wrapper - builds an external commit from a served GroupInfo and stages it.
   *  The native command returns the (group_id, commit) tuple; the group joins the known-groups cache. */
  protected async joinByExternalCommit(
    groupInfoBytes: Uint8Array
  ): Promise<{ groupId: string; commit: Uint8Array }> {
    const [groupId, commit] = await this.native<[string, number[]]>(
      'rejoindre_par_commit_externe',
      {
        groupInfoBytes: Array.from(groupInfoBytes),
      }
    );
    this.dropListedForgetOfInstalledGroup(groupId);
    this._knownGroups.add(groupId);
    await this.refreshEpochCache(groupId);
    return { groupId, commit: new Uint8Array(commit) };
  }

  /** Tauri-native `invoke` wrapper - calls `trailer_welcome`, updates the known-groups cache, refreshes the epoch, and returns the derived groupId. */
  async processWelcome(welcomeBytes: Uint8Array, ratchetTreeBytes?: Uint8Array): Promise<string> {
    const groupId = await this.native<string>('trailer_welcome', {
      welcomeBytes: Array.from(welcomeBytes),
      ratchetTreeBytes: ratchetTreeBytes ? Array.from(ratchetTreeBytes) : null,
    });
    this.dropListedForgetOfInstalledGroup(groupId);
    this._knownGroups.add(groupId);
    await this.refreshEpochCache(groupId);
    return groupId;
  }

  /**
   * Native `invoke` wrapper - encrypts via `envoyer_message_bytes`, which appends this device's
   * author signature (`mls-core/src/authorship.rs`) and advances the live send ratchet. Ordering
   * and persistence: `sendMessage`. The native side refuses, typed, a group whose state holds a
   * staged commit ({@link StagedCommitPendingError}): the state decides, not the session's index of
   * it.
   */
  protected async encryptForSend(
    groupId: string,
    messageBytes: Uint8Array
  ): Promise<AuthoredFrame> {
    const res = await this.native<SealOutcome>('envoyer_message_bytes', {
      groupId,
      messageBytes: Array.from(messageBytes),
    });
    if (res.status === 'commitPending') {
      console.warn(
        `[MLS][Tauri] ${groupId.slice(0, 8)}... send refused natively: a staged commit is unsettled`
      );
      throw new StagedCommitPendingError(groupId);
    }
    return {
      sealed: Uint8Array.from(res.ciphertext),
      authorProof: Uint8Array.from(res.authorProof),
    };
  }

  /** Native `invoke` wrapper - see {@link IMlsService.takeForkFindings}. */
  async takeForkFindings(): Promise<ForkFinding[]> {
    return this.native<ForkFinding[]>('prendre_constats_fork');
  }

  /** Tauri-native `invoke` wrapper - decrypts a raw MLS ciphertext via `recevoir_message_bytes`; returns null for commit or proposal frames. */
  async processIncomingMessage(
    groupId: string,
    messageBytes: Uint8Array,
    envelope?: EnvelopeSender,
    keepAs?: string
  ): Promise<DecryptedApplication | null> {
    // `keepAs`: the native command keeps a key-group frame's plaintext under the same manager lock
    // that spends its generation (mls-desync-prevention section 11).
    const res = await this.native<{
      data: number[];
      sender: string | null;
      author: AuthorVerdict;
    } | null>('recevoir_message_bytes', {
      groupId,
      messageBytes: Array.from(messageBytes),
      keepAs: keepAs ?? null,
    });
    // Null is a commit or a proposal - the one result that may have moved the epoch, and the
    // commit replay reads `getEpoch` on the very next line (see `refreshEpochCache`).
    if (!res) {
      await this.refreshEpochCache(groupId);
      return null;
    }
    const plaintext = Uint8Array.from(res.data);
    if (keepAs !== undefined) {
      noteFrameKept(this.userId, keepAs, res.sender, plaintext);
    }
    assertVerifiedSender(groupId, envelope, res.sender);
    return { plaintext, author: res.author };
  }

  /** Single IPC crossing for an ordered page of ciphertexts (history catch-up on native MLS). */
  async processIncomingMessagesBatch(
    groupId: string,
    messages: Uint8Array[]
  ): Promise<MlsBatchProcessResult[]> {
    if (messages.length === 0) return [];
    const raw = await this.native<BatchDecryptRow[]>('recevoir_messages_batch', {
      groupId,
      messages: messages.map((m) => Array.from(m)),
    });
    // A page may carry commits; one read covers the whole batch.
    await this.refreshEpochCache(groupId);
    return mapNativeBatchDecryptResults(raw);
  }

  /** Tauri-native `invoke` wrapper - calls `exporter_secret` in Rust to derive a keying-material export for channel encryption. */
  async exportSecret(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<Uint8Array> {
    const res = await this.native<number[]>('exporter_secret', {
      groupId,
      label,
      context: Array.from(context),
      keyLen,
    });
    return new Uint8Array(res);
  }

  /** Tauri-native `invoke` wrapper - `exporter_secret_at_epoch`: the secret and the epoch it ran at, under one native lock. */
  async exportSecretAtEpoch(
    groupId: string,
    label: string,
    context: Uint8Array,
    keyLen: number
  ): Promise<{ secret: Uint8Array; epoch: number }> {
    const res = await this.native<{ secret: number[]; epoch: number }>('exporter_secret_at_epoch', {
      groupId,
      label,
      context: Array.from(context),
      keyLen,
    });
    return { secret: new Uint8Array(res.secret), epoch: res.epoch };
  }

  /** Tauri-native `invoke` wrapper - publishes this device's static fallback KeyPackage to the delivery service, including device name/OS metadata. */
  async publishKeyPackage(keyPackage: DatedKeyPackage): Promise<void> {
    const base64 = toBase64(keyPackage.bytes);
    const storedName =
      localStorage.getItem(ACCOUNT_KEY.deviceName(this.userId, this.deviceId)) || undefined;
    const deviceAppVersion = getClientAppVersion();
    const deviceOs = detectRuntimeDeviceOs('desktop');
    const pushes = deviceOs === 'android' || deviceOs === 'ios';
    // The OS's notification state, read here at every unlock and renewal; undefined is unknown.
    const notificationState = pushes ? await notificationStateReport() : undefined;
    const answer = await this.delivery.registerDeviceKeyPackage({
      keyPackageBase64: base64,
      notAfterSecs: keyPackage.notAfterSecs,
      deviceName: storedName,
      deviceOs,
      deviceAppVersion,
      composedTitlesVersion: composedTitlesVersionForNative(deviceOs),
      ...(pushes ? { pushOutcome: pushOutcomeForReport() } : {}),
      ...(notificationState ? { notificationState } : {}),
    });
    // The delivery service's push row is the fact a registration is owed against - this call runs at
    // every unlock and every key-package renewal, so a lost or never-written row is re-driven here.
    if (pushes) {
      reconcilePushRegistration(answer.pushRegistered);
      // A state that changes between two unlocks reaches the server when the native side says so;
      // this account's sender replaces any earlier one, and one re-read covers a cold-start event
      // that fired before it existed.
      void armNotificationStateReport(
        (report) =>
          this.delivery
            .updateDeviceMetadata(this.userId, this.deviceId, { notificationState: report })
            .then(() => undefined),
        notificationState
      );
    }
  }

  /** Returns the list of MLS group IDs known locally, populated from Rust via `lister_groupes` at init time. */
  getLocalGroups(): string[] {
    return [...this._knownGroups];
  }

  /**
   * Tauri-native `invoke` wrapper - `groupe_actif`. See {@link IMlsService.isGroupActive}.
   *
   * Read live from Rust rather than mirrored into `_knownGroups`: a cached membership flag is a
   * second copy of a fact OpenMLS already stores durably, and the only way the two can differ is
   * the way that matters - the cache saying we are still in a group we were removed from. It
   * propagates the Rust error, which is what an unheld group answers.
   */
  async isGroupActive(groupId: string): Promise<boolean> {
    return this.native<boolean>('groupe_actif', { groupId });
  }

  /**
   * Tauri-native `invoke` wrapper - every leaf identity (`userId:deviceId`) in the group's tree.
   *
   * Read live from Rust rather than cached: unlike the epoch, nothing here mirrors the tree, and a
   * stale roster is exactly the input a removal decision must never be given. It propagates the
   * Rust error, which is what an unheld group answers - never an empty tree.
   */
  async getGroupMemberIdentities(groupId: string): Promise<string[]> {
    return this.native<string[]>('lister_identites_membres', { groupId });
  }

  /** Releases the held kind of a conversation that ended for good (`liberer_type_de_conversation`). */
  async releaseHeldKind(groupId: string): Promise<void> {
    await this.native<void>('liberer_type_de_conversation', { groupId });
  }

  /** The marker the group's signed context carries (`lire_type_de_conversation`). */
  async getConversationKind(groupId: string): Promise<ConversationKindReading> {
    return readingFromParts(await this.native<string[]>('lire_type_de_conversation', { groupId }));
  }

  /** Classifies a group for the admission rule (`definir_politique_admission`). */
  async setAdmissionPolicy(groupId: string, policy: 'closed' | 'open'): Promise<void> {
    // Gated and COUNTED like a creation: the policy is state the export must carry.
    await this.withinHandOffGate('setAdmissionPolicy', () =>
      this.native<void>('definir_politique_admission', { groupId, policy })
    );
  }

  /** The tree's signature key for one leaf, or null when it has none (`graine_member_signature_key`). */
  async memberSignatureKey(groupId: string, identity: string): Promise<Uint8Array | null> {
    const key = await this.native<number[] | null>('graine_member_signature_key', {
      groupId,
      identity,
    });
    return key ? new Uint8Array(key) : null;
  }

  /** The leaf carrying a package's signature key, or null (`feuille_portant_cle`). */
  async leafHoldingKeyOf(groupId: string, keyPackage: Uint8Array): Promise<string | null> {
    return this.native<string | null>('feuille_portant_cle', {
      groupId,
      keyPackage: Array.from(keyPackage),
    });
  }

  /** The key group's clean run at its current epoch (`graine_run`), read live under the manager lock. */
  async graineRun(groupId: string): Promise<GraineRunReading> {
    return this.native<GraineRunReading>('graine_run', { groupId });
  }

  /** This device's credential key signs `message` (`graine_sign_with_device_credential`). */
  async signWithDeviceCredential(message: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(
      await this.native<number[]>('graine_sign_with_device_credential', {
        message: Array.from(message),
      })
    );
  }

  /** The Rust engine's Ed25519 commands: the one standalone implementation, `tauriGraineSignatureEngine`. */
  graineSignatureEngine(): GraineSignatureEngine {
    return tauriGraineSignatureEngine();
  }

  /** The Rust engine's HPKE commands for a sealed history answer (`tauriHistorySealEngine`). */
  historySealEngine(): HistorySealEngine {
    return tauriHistorySealEngine();
  }

  /**
   * The MLS epoch of a group, from the cache every epoch-moving native call refreshes (see
   * `refreshEpochCache` and `syncGroupCachesFromNative`). 0 for a group this device does not hold.
   */
  getEpoch(groupId: string): number {
    return this._epochByGroupId.get(groupId) ?? 0;
  }

  /** Tauri-native `invoke` wrapper - calls `oublier_groupe` in Rust to drop local MLS state and removes the group from the epoch cache. */
  forgetGroup(groupId: string, minEpoch = 0): void {
    // A forget is a cache write like any reading: stamped, so a sync or refresh that started
    // before it cannot bring the group back (see `_cacheStamp`).
    this._cacheStamp.set(groupId, this.nextCacheStamp(groupId));
    // The epoch the page believed at the listing: the reload skips a tree replaced since.
    const epochAtListing = this._epochByGroupId.get(groupId) ?? 0;
    this._epochByGroupId.delete(groupId);
    // Keep `_knownGroups` in sync synchronously (Web reads WASM live via get_groups()).
    this._knownGroups.delete(groupId);
    // HANDED OFF: the native forget is LISTED, not parked and not tracked. `persistState` awaits every
    // tracked mutation, so a parked one would make the export wait for the reload that waits for the
    // export; and a forget applied AFTER the reload's cache sync would delete a group the page already
    // believes held (a join answering "already held"). The reload applies the list right after the
    // swap, before the cache sync and the release ({@link applyPendingForgets}), then owes a checkpoint.
    // WHAT IS DURABLE, AND WHEN: the caches now; the manager and `mls.bin` at the return. A kill
    // before the return restores the group from the engine's state, with no `minEpoch` - the server
    // already holds the leave, and the next cold start reconciles it as it did before the gate.
    // LISTED ONLY WHILE THE RELOAD HAS NOT ANSWERED: once it did, the page owns the state again and a
    // forget made while the return finishes (the list applied, the caches syncing, the hold not yet
    // released) goes straight to the manager. Listed then, it would wait for the NEXT absence: the caches
    // drop the group, the manager keeps it, the next checkpoint writes it back, and a stale forget deletes
    // the healed group.
    if (this.isHandedOffAwaitingReload) {
      const listed = this.pendingForgets.get(groupId);
      this.pendingForgets.set(groupId, {
        minEpoch: Math.max(minEpoch, listed?.minEpoch ?? 0),
        epoch: Math.max(epochAtListing, listed?.epoch ?? 0),
      });
      console.log(
        `[MLS] forgetGroup ${groupId.slice(0, 8)}... listed: the state is handed off, the native forget follows the reload`
      );
      return;
    }
    // A listed forget of this group (an unknown failure at an earlier return kept it) is replaced by this
    // direct one: left listed, it would delete the group again at the next return, healthy or re-joined.
    this.pendingForgets.delete(groupId);
    this.forgetGroupNatively(groupId, minEpoch);
  }

  /**
   * A group installed (created, joined, Welcomed) is a NEW tree: a forget still listed for it belongs to
   * the tree it replaced and must never delete this one at a later return.
   */
  private dropListedForgetOfInstalledGroup(groupId: string): void {
    if (this.pendingForgets.delete(groupId)) {
      console.log(
        `[MLS][Tauri] listed forget of ${groupId.slice(0, 8)}... dropped: the group was installed again`
      );
    }
  }

  /** The forgets asked while the state was handed off, applied by the reload after the swap. */
  private pendingForgets = new Map<string, { minEpoch: number; epoch: number }>();

  /**
   * Applies the forgets listed during the hand-off to the manager the reload just installed (or kept),
   * BEFORE the caches are re-read from it and before the hold is released, so the page and the manager
   * agree when the parked work runs. A checkpoint is owed afterwards.
   */
  private async applyPendingForgets(): Promise<void> {
    if (this.pendingForgets.size === 0) return;
    const listed = [...this.pendingForgets];
    this.pendingForgets.clear();
    console.log(`[MLS][Tauri] applying ${listed.length} forget(s) listed during the hand-off`);
    // WHICH GROUPS THE MANAGER HOLDS IS A FACT FROM THE LISTING, never read off an error: a failed epoch
    // read is "unknown", not "absent". The two are told apart by what answered, not by a message.
    let heldGroups: Set<string> | null = null;
    try {
      heldGroups = new Set(await this.native<string[]>('lister_groupes'));
    } catch (e) {
      console.warn(
        '[MLS][Tauri] could not list the groups at the deferred forgets - they stay listed:',
        e
      );
    }
    for (const [groupId, entry] of listed) {
      const { minEpoch, epoch } = entry;
      const short = groupId.slice(0, 8);
      if (heldGroups === null) {
        this.pendingForgets.set(groupId, entry);
        continue;
      }
      if (!heldGroups.has(groupId)) {
        console.log(
          `[MLS][Tauri] deferred forget of ${short}... skipped: the manager holds no such group`
        );
        continue;
      }
      try {
        // A TREE REPLACED SINCE THE LISTING is not the one the forget was asked of: an epoch-0
        // re-bootstrap (a Welcome for the same group id) restarts below the listed epoch. A group listed
        // at epoch 0 (the page never read an epoch for it) cannot be told apart, and reaching that needs a
        // group the page never read, forgotten during an absence in which the same id was re-bootstrapped:
        // nearly unreachable, and the forget then does what it always did.
        const held = await this.native<number>('obtenir_epoch', { groupId });
        if (held < epoch) {
          console.warn(
            `[MLS][Tauri] deferred forget of ${short}... skipped: the tree was replaced since (epoch ${held} < ${epoch})`
          );
          continue;
        }
        await this.native('oublier_groupe', { groupId, minEpoch });
      } catch (e) {
        // UNKNOWN, so NOT skipped: the forget stays listed for the next return.
        console.warn(`[MLS] deferred forget of ${short}... failed, it stays listed:`, e);
        this.pendingForgets.set(groupId, entry);
      }
    }
    this.oweCheckpointAfterHandOff();
  }

  /** Writes the checkpoint a deferral or a forget owes, once the page owns the state again. */
  private settleOwedCheckpoint(): void {
    const stamp = this.checkpointOwedStamp();
    if (stamp === null) return;
    void this.persistCheckpoint().then(
      () => this.clearCheckpointOwed(stamp),
      (e: unknown) =>
        console.error('[MLS][Tauri] the checkpoint owed after the hand-off failed - still owed:', e)
    );
  }

  /** The native half of {@link forgetGroup}, tracked so a checkpoint waits for it. */
  private forgetGroupNatively(groupId: string, minEpoch: number): void {
    this.trackRustMutation(
      this.native('oublier_groupe', { groupId, minEpoch }).catch((e) => {
        console.warn('[MLS] forgetGroup error:', e);
        // The native manager may still hold it: re-read both caches from the manager.
        return this.syncGroupCachesFromNative()
          .then(() => undefined)
          .catch((err) =>
            console.error(
              '[MLS][Tauri] re-listing groups after a failed forget failed:',
              String(err)
            )
          );
      })
    );
  }
}
