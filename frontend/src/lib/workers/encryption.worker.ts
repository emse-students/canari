// encryption.worker.ts - WebRTC Encoded Transform (insertable streams) for MLS-derived call keys.

import { isValidOpusPacket } from '../utils/opusPacket';
import { clearHeaderBytes, framesAsVp8 } from '../utils/callVideoFrame';
import {
  CALL_KEY_ID_MAX,
  callMediaKind,
  DECRYPT_MISMATCH_FAILURES,
  frameAad,
  readKeyId,
  writeKeyId,
  type CallTransformOptions,
} from '../utils/callFrameAad';
import type { CallMediaKind } from '../utils/callE2eReport';

/** Minimal typing for RTCTransformEvent (DOM lib may omit it in worker context). */
interface TransformEventLike {
  transformer: {
    readable: ReadableStream;
    writable: WritableStream;
    options?: Partial<CallTransformOptions>;
  };
}

/**
 * The keys this worker holds (`utils/callKeys.ts`): ONE send key, and one receive key per sender it
 * opens frames of. A 1:1 call holds a single receive key under `DIRECT_PEER` (`setKeys`); a group
 * call holds one per other participant, keyed by that participant's user id (`setGroupKeys`,
 * `addReceiveKey`, `dropReceiveKey`), and each receiver transform is told whose frames it carries
 * (`CallTransformOptions.peer`). Each key is imported for its ONE use, so the send key cannot open a
 * frame and no receive key can seal one.
 */
let sendKey: CryptoKey | null = null;
/** SHA-256 of the raw send key: a receive key equal to it is refused, without keeping the bytes. */
let sendDigest: string | null = null;
/**
 * The key id the send key is sealed under in every frame (`utils/callKeys.ts`, `callKeyId`), or
 * `null` in a 1:1 call, whose frames carry none. A group call always has one.
 */
let sendKeyId: number | null = null;

/** One key of one sender: the id its frames name it by (`null` = a 1:1 call), the key, its digest. */
interface Generation {
  id: number | null;
  key: CryptoKey;
  digest: string;
}
/**
 * What this worker opens ONE sender's frames with. A group call rolls its keys when the group's MLS
 * epoch moves (`rollKeys`), so a sender is held under at most TWO generations: the `current` one,
 * and the `previous` one until the first frame of the current one opens (`retirePrevious`). A frame
 * names its generation in its IV (`readKeyId`), so no key is ever tried to find the right one.
 * `retiredId` remembers only the id of the generation dropped, so a straggler of it is told from a
 * frame of a key this worker never held.
 */
interface PeerKeys {
  current: Generation;
  previous: Generation | null;
  retiredId: number | null;
  /**
   * The id of a generation dropped by a SECOND rollover before this sender ever opened under its
   * successor: the sender never switched (its frames still carry the old id, or none reach us),
   * which is not a straggler of a switch that happened (`retiredId`).
   */
  abandonedId: number | null;
}
const receiveKeys = new Map<string, PeerKeys>();
/** The receive-key slot of a 1:1 call, whose receiver transforms name no peer. */
const DIRECT_PEER = '';

/**
 * A participant's id as every map here keys it: lowercased, as `deriveGroupCallKeys` derives it
 * (`senderContext`), so a page that posts `Bob` and a transform that names `bob` meet one key.
 */
function normalizePeer(peer: string): string {
  return peer.toLowerCase();
}
const ivLength = 12;
let decryptFailures = 0;
/** The same failures per kind: a video key mismatch or a mangled clear header shows apart. */
const decryptFailuresBy = { audio: 0, video: 0 };
/**
 * Video frames NOT framed as VP8 (`framesAsVp8`): their transform's codec was not known to be VP8,
 * or their metadata named another codec. Encrypted WHOLE, so the receiver cannot decode them - the
 * call's video m-lines are meant to carry VP8 only.
 */
let videoCodecUnexpected = 0;
/**
 * Sender VIDEO frames shorter than their clear header (`encryptFrame`): not a VP8 frame an encoder
 * emits, and one that cannot be framed so the receiver splits it the same way - dropped, never sent.
 */
let videoTooShortSent = 0;
/** Frames whose transform threw (`onrtctransform`'s catch): each one was lost, never forwarded. */
let transformErrors = 0;
/** Receiver frames too short to carry an IV, dropped before any decrypt (see `decryptFrame`). */
let tooShort = 0;
/** How many of the too-short frames were EMPTY (carry nothing; counted, not named). */
let tooShortEmpty = 0;
// Per-kind counters so the logs unambiguously show whether *video* (not just audio)
// frames flow through the E2E transform - critical for diagnosing black remote video.
const encrypted = { audio: 0, video: 0 };
const decrypted = { audio: 0, video: 0 };
let videoKeyframesIn = 0;
let droppedNoKey = 0;
/** What one participant's RECEIVER transforms did with its frames (`byPeer` in the report). */
interface PeerCounts {
  decrypted: number;
  failed: number;
  droppedNoKey: number;
  /** Frames naming a key id this worker holds no key for: refused, never tried (`decryptFrame`). */
  unknownKeyId: number;
  /** Stragglers of a key retired once the sender's new key opened (`retirePrevious`): refused. */
  lateRetired: number;
  /** Frames still sealed under a key dropped before the sender ever switched (`rollKeys`). */
  neverSwitched: number;
}
/**
 * The receiver outcomes PER PARTICIPANT, keyed by the transform's `peer` (`''` is the 1:1 slot).
 * WHY (WP-GC2 end-to-end run, 2026-11-13): a group call's totals hide a leg that never opened
 * behind the legs that did - three senders decrypting 250 frames each and a fourth decrypting
 * none add up to a healthy-looking 750. Each directed leg is judged on its own counts.
 */
const byPeer: Record<string, PeerCounts> = {};

/** The counts of `peer`, created on its first frame. */
function countsOf(peer: string): PeerCounts {
  byPeer[peer] ??= {
    decrypted: 0,
    failed: 0,
    droppedNoKey: 0,
    unknownKeyId: 0,
    lateRetired: 0,
    neverSwitched: 0,
  };
  return byPeer[peer];
}
/** Plaintext audio payloads that are NOT Opus packets, per side (see `checkOpus`). */
const opusInvalid = { sender: 0, receiver: 0 };
/** Receiver payloads that decrypted TWICE with the call key: the sender encrypted them twice. */
let doubleEncrypted = 0;
/** Frames whose `getMetadata()` threw (see `frameMetadata`). */
let metadataFailures = 0;
/** Every transformer this worker was handed is numbered, and counted per side (`onrtctransform`). */
let transformerSeq = 0;
const transformersPerSide: Record<string, number> = {};
/**
 * Every frame the engine handed a transform, per side, counted BEFORE anything can drop or throw:
 * the one number that says whether the transform is in the media path at all (`report`).
 */
const framesIn: Record<string, number> = {};
/**
 * The same count keyed `<epoch>|<side>|<kind>` (`framesKey`): the epoch is the peer connection the
 * transform was made for (`CallService` passes it in the transform's options), so a rebuilt peer
 * connection is judged on ITS frames, not the dead one's, and audio and video are judged apart.
 */
const framesInBy: Record<string, number> = {};

/** The key of `framesInBy`, shared with the main thread (`utils/callE2eReport.ts` reads it). */
function framesKey(epoch: number | undefined, side: string, kind: string): string {
  return `${epoch ?? 0}|${side}|${kind}`;
}
/**
 * The IVs of the last frames this worker ENCRYPTED, as hex. A sender input that STARTS with one of
 * them is a frame this worker already encrypted, handed back for a second pass: exact, and no
 * decrypt (the IV is 12 random bytes, so a real Opus payload never matches by chance).
 */
const recentIvs: string[] = [];
const recentIvSet = new Set<string>();
const RECENT_IVS = 64;
/** RTP timestamps remembered per sender transformer, to see one frame handed over twice. */
const RECENT_TS = 64;
/** The sender audio shape is posted after this many frames, then every `SHAPE_EVERY` IF anomalous. */
const SHAPE_FIRST = 50;
const SHAPE_EVERY = 1500;
/** `onrtctransform` is the standard handler (Firefox 117+); typed explicitly for workers. */
type RtcTransformWorkerScope = typeof self & {
  onrtctransform: ((event: Event) => void) | null;
};

const workerScope = self as RtcTransformWorkerScope;

/** One receive key as the page posts it: whose frames it opens, and its raw bytes. */
interface PostedPeerKey {
  peer: string;
  key: ArrayBuffer;
}

/** The messages the page sends this worker (raw key bytes, never a `CryptoKey`). */
interface WorkerCommand {
  type: string;
  tag?: string;
  send?: ArrayBuffer;
  receive?: ArrayBuffer | PostedPeerKey[];
  peer?: string;
  key?: ArrayBuffer;
  /** The key id of a group call's keys (`callKeyId`): in every group key command, absent in 1:1. */
  keyId?: number;
  /**
   * Which rollover a `rollGroupKeys` is: echoed on its `keysRolled` and on every `keyError` it
   * causes, so the page tells ITS answer from a refusal of another command (a `keyError` without
   * a peer is not enough to name one).
   */
  rollId?: number;
  /** A `rollGroupKeys` whose secret the page proved (as bytes) changed under the SAME key id: replaced in place. */
  replace?: boolean;
}

/**
 * EVERY COMMAND RUNS AFTER THE ONE POSTED BEFORE IT. The key commands await (`digestOf`,
 * `importKey`), and a handler that ran on each message as it came would let them interleave: an
 * `addReceiveKey` posted after a `setGroupKeys` could finish first and be wiped by its `clear()`,
 * a `dropReceiveKey` could run inside an add's import and the dropped key come back. One promise
 * chain applies them in the order the page posted them - the order is the proof, not a timing.
 * The same order is what makes a rollover deterministic: the page posts `rollGroupKeys` after it
 * processed the commit, and every frame this worker seals after that command carries the new id.
 */
let commandQueue: Promise<void> = Promise.resolve();

self.onmessage = (event: MessageEvent<WorkerCommand>): Promise<void> | undefined => {
  if (event.origin && event.origin !== self.location.origin) return undefined;
  const data = event.data;
  commandQueue = commandQueue.then(() => handleCommand(data));
  // The engine ignores a handler's return value; a test awaits it to read the command's effect.
  return commandQueue;
};

/** One command, run in its turn by {@link commandQueue}; a failure is posted, never thrown on. */
async function handleCommand(data: WorkerCommand): Promise<void> {
  try {
    switch (data?.type) {
      case 'report':
        self.postMessage(workerReport(data.tag ?? ''));
        return;
      case 'setKeys':
        // A 1:1 call: one send key, one receive key for the other end, no key id in any frame.
        await installKeys(
          data.send,
          [{ peer: DIRECT_PEER, key: data.receive as ArrayBuffer | undefined }],
          null
        );
        return;
      case 'setGroupKeys':
        // A group call: one send key, one receive key per other participant (possibly none yet).
        await installKeys(
          data.send,
          Array.isArray(data.receive) ? data.receive : [],
          groupKeyId(data)
        );
        return;
      case 'rollGroupKeys':
        // The group's epoch moved: a new generation of every key, under a new key id.
        await rollKeys(
          data.send,
          Array.isArray(data.receive) ? data.receive : [],
          groupKeyId(data),
          data.rollId,
          data.replace === true
        );
        return;
      case 'holdSend':
        holdSend(data.rollId);
        return;
      case 'addReceiveKey':
        await addReceiveKey(data.peer, data.key, groupKeyId(data));
        return;
      case 'dropReceiveKey': {
        if (typeof data.peer !== 'string' || data.peer === DIRECT_PEER) {
          self.postMessage({
            type: 'keyError',
            peer: data.peer,
            detail: 'a receive key drop without a participant',
          });
          return;
        }
        const peer = normalizePeer(data.peer);
        receiveKeys.delete(peer);
        self.postMessage({ type: 'peerKeyDropped', peer });
        return;
      }
    }
  } catch (e) {
    self.postMessage({
      type: 'keyError',
      peer: data?.peer,
      detail: String(e),
      ...(data?.rollId === undefined ? {} : { rollId: data.rollId }),
    });
  }
}

/** The key id a group key command carries: a 16-bit integer, or `null` for a command without one. */
function groupKeyId(data: WorkerCommand): number | null {
  const id = data.keyId;
  return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id <= CALL_KEY_ID_MAX
    ? id
    : null;
}

/** SHA-256 of raw key bytes, in hex: how two keys are compared without keeping either. */
async function digestOf(raw: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Why a raw key cannot be used, or `null`: AES-256 only. */
function lengthProblem(what: string, raw: ArrayBuffer | undefined): string | null {
  if (!raw || raw.byteLength !== 32) return `invalid ${what} key length ${raw?.byteLength ?? 0}`;
  return null;
}

/** A whole set of keys, checked and imported but not yet applied (`prepareKeySet`). */
interface PreparedKeys {
  send: Generation;
  receive: Map<string, Generation>;
}

/**
 * Checks and imports a whole key set under `keyId`, applying NOTHING: the set, or a `keyError` and
 * `null`. A receive key EQUAL to the send key is refused (it would put two senders back in one nonce
 * space and let a reflected frame open - only a broken derivation makes it), and so are two
 * participants given one key.
 */
async function prepareKeySet(
  send: ArrayBuffer | undefined,
  receive: Array<{ peer: string; key: ArrayBuffer | undefined }>,
  keyId: number | null,
  extra: { rollId?: number } = {}
): Promise<PreparedKeys | null> {
  const problem =
    lengthProblem('send', send) ??
    receive.map((r) => lengthProblem('receive', r.key)).find((p) => p !== null) ??
    null;
  if (problem) {
    self.postMessage({ type: 'keyError', detail: problem, ...extra });
    return null;
  }
  const digest = await digestOf(send!);
  const digests = new Map<string, string>();
  const seen = new Set<string>();
  for (const r of receive) {
    const d = await digestOf(r.key!);
    if (d === digest) {
      self.postMessage({
        type: 'keyError',
        detail: 'the send and receive keys are equal',
        ...extra,
      });
      return null;
    }
    // Two senders under one key share one nonce space, and either could pass for the other.
    if (seen.has(d)) {
      self.postMessage({
        type: 'keyError',
        detail: 'two participants were given one receive key',
        ...extra,
      });
      return null;
    }
    seen.add(d);
    digests.set(normalizePeer(r.peer), d);
  }
  const importedSend = await crypto.subtle.importKey('raw', send!, { name: 'AES-GCM' }, false, [
    'encrypt',
  ]);
  const imported = new Map<string, Generation>();
  for (const r of receive) {
    const peer = normalizePeer(r.peer);
    imported.set(peer, {
      id: keyId,
      key: await crypto.subtle.importKey('raw', r.key!, { name: 'AES-GCM' }, false, ['decrypt']),
      digest: digests.get(peer)!,
    });
  }
  return { send: { id: keyId, key: importedSend, digest }, receive: imported };
}

/**
 * Replaces EVERY key at once - the send key and the whole receive map - then posts `keyReady`. All
 * or nothing: a frame never meets one call's send key and another's receive key, and a refused set
 * leaves the previous one in place. `keyId` is the group call's key id; `null` is a 1:1 call, whose
 * frames carry none. A group call's keys without a valid one are refused: a frame sealed without an
 * id could not be told from one of another generation.
 */
async function installKeys(
  send: ArrayBuffer | undefined,
  receive: Array<{ peer: string; key: ArrayBuffer | undefined }>,
  keyId: number | null
): Promise<void> {
  const isGroup = !(receive.length === 1 && receive[0].peer === DIRECT_PEER);
  if (isGroup && keyId === null) {
    self.postMessage({ type: 'keyError', detail: 'group call keys without a valid key id' });
    return;
  }
  const set = await prepareKeySet(send, receive, keyId);
  if (!set) return;
  sendKey = set.send.key;
  sendDigest = set.send.digest;
  sendKeyId = keyId;
  receiveKeys.clear();
  for (const [peer, gen] of set.receive) {
    receiveKeys.set(peer, { current: gen, previous: null, retiredId: null, abandonedId: null });
  }
  self.postMessage({ type: 'keyReady', peers: receiveKeys.size });
}

/**
 * THE KEY ROLLOVER (a group call, the group's MLS epoch moved): installs a new generation of EVERY
 * key under a new key id, in one step. After it this worker SEALS under the new key only - the old
 * send key is gone, so a member removed by the commit is not given another frame it could open - and
 * it OPENS each sender it still holds under the new key AND, until that sender's first frame under
 * the new key opens (`retirePrevious`), under the key it held before. A sender absent from the new
 * set (a member the commit removed) loses its keys at once. Refused, with the previous set left in
 * place, for a call that was never keyed as a group call, a missing id, or the id already current
 * while a send key is held (the epoch moved by a multiple of 65 536: it could not be told from the
 * key it replaces) UNLESS the page says `replace`, having compared the secrets as bytes: then the
 * secret is replaced in place under the same id. The same id with the send key withdrawn is a
 * restore: only the send key returns.
 */
async function rollKeys(
  send: ArrayBuffer | undefined,
  receive: Array<{ peer: string; key: ArrayBuffer | undefined }>,
  keyId: number | null,
  rollId: number | undefined,
  replace = false
): Promise<void> {
  const extra = rollId === undefined ? {} : { rollId };
  const refuse = (detail: string) => self.postMessage({ type: 'keyError', detail, ...extra });
  // A held send (`holdSend`) keeps its id: the call WAS keyed, only its key is withdrawn.
  if (sendKeyId === null) {
    refuse('a rollover of a call that holds no group keys');
    return;
  }
  if (keyId === null) {
    refuse('a rollover without a valid key id');
    return;
  }
  if (replace && keyId === sendKeyId) {
    // THE PAGE PROVED THE SECRET CHANGED UNDER THE SAME ID (a fork repair or an external rejoin
    // landing on the same epoch number, or the 16-bit id wrapping): compared as bytes there, so it
    // is a replacement, not a refusal. The ids cannot tell the generations apart, so nothing is
    // kept as `previous`: a frame still sealed under the old secret fails to open, which is the
    // honest outcome of a secret that no longer authorises anyone.
    const set = await prepareKeySet(send, receive, keyId, extra);
    if (!set) return;
    if (sendKey && set.send.digest === sendDigest) {
      refuse(`a replacement under key id ${keyId} carries the send key already held`);
      return;
    }
    const droppedPeers = [...receiveKeys.keys()].filter((p) => !set.receive.has(p));
    sendKey = set.send.key;
    sendDigest = set.send.digest;
    receiveKeys.clear();
    for (const [peer, gen] of set.receive) {
      receiveKeys.set(peer, { current: gen, previous: null, retiredId: null, abandonedId: null });
    }
    self.postMessage({
      type: 'keysRolled',
      keyId,
      peers: receiveKeys.size,
      dropped: droppedPeers,
      ...extra,
    });
    return;
  }
  if (keyId === sendKeyId && sendKey) {
    refuse(`a rollover to the key id already current (${keyId})`);
    return;
  }
  const set = await prepareKeySet(send, receive, keyId, extra);
  if (!set) return;
  if (keyId === sendKeyId) {
    // The id says the epoch did not move, so the key must be the one withdrawn: a different key
    // under the same id is a derivation that disagrees with itself, never installed.
    if (sendDigest !== null && set.send.digest !== sendDigest) {
      const detail = `a restore under the held key id ${keyId} carries another send key than the one withdrawn`;
      console.error(`[CallWorker] ${detail}`);
      refuse(detail);
      return;
    }
    // A RESTORE, not a rollover: no epoch moved, only the send key was withdrawn (`holdSend`). The
    // receive keys are the same generation as the ones held, so they stay untouched - copying
    // `current` into `previous` would fake a switch, and a peer still at the old epoch would be
    // reported as abandoned although nothing changed.
    sendKey = set.send.key;
    sendDigest = set.send.digest;
    self.postMessage({
      type: 'keysRolled',
      keyId,
      peers: receiveKeys.size,
      dropped: [],
      ...extra,
    });
    return;
  }
  const next = new Map<string, PeerKeys>();
  for (const [peer, gen] of set.receive) {
    const held = receiveKeys.get(peer);
    // `previous` still held means the sender never opened under `current`: that is a sender that
    // never switched, told apart from a straggler of a switch that happened (`abandonedId`).
    const neverSwitched = held?.previous ?? null;
    if (neverSwitched) {
      self.postMessage({
        type: 'peerNeverSwitched',
        peer,
        abandonedKeyId: neverSwitched.id,
        heldKeyId: held!.current.id,
        newKeyId: keyId,
      });
    }
    next.set(peer, {
      current: gen,
      previous: held?.current ?? null,
      retiredId: held?.retiredId ?? null,
      abandonedId: neverSwitched ? neverSwitched.id : (held?.abandonedId ?? null),
    });
  }
  const droppedPeers = [...receiveKeys.keys()].filter((p) => !next.has(p));
  sendKey = set.send.key;
  sendDigest = set.send.digest;
  sendKeyId = keyId;
  receiveKeys.clear();
  for (const [peer, keys] of next) receiveKeys.set(peer, keys);
  self.postMessage({
    type: 'keysRolled',
    keyId,
    peers: receiveKeys.size,
    dropped: droppedPeers,
    ...extra,
  });
}

/**
 * WITHDRAWS THE SEND KEY after a rollover the page could not complete: the group has moved to an
 * epoch whose keys this device did not manage to derive, so the key it still holds is one the new
 * epoch no longer authorises (a member the commit removed holds it too). The sender transforms then
 * drop every frame (`droppedNoKey`) instead of sealing under it - the call goes silent rather than
 * audible to a removed member - while the receive keys stay, so what others still send opens. The key
 * id is kept, so a later `rollGroupKeys` (the retry of the next wake) installs the new generation.
 */
function holdSend(rollId: number | undefined): void {
  // The key goes, its digest stays: a same-id restore must put back THE key withdrawn (`rollKeys`).
  sendKey = null;
  self.postMessage({
    type: 'sendHeld',
    keyId: sendKeyId,
    ...(rollId === undefined ? {} : { rollId }),
  });
}

/**
 * Adds (or replaces) ONE participant's receive key in a group call - a participant who arrived after
 * the call was keyed - and posts `peerKeyReady` naming it, which the page awaits before it creates
 * that participant's peer connection. Refused (`keyError`) for a call never keyed - a withdrawn
 * send key is no reason, receiving needs none - and for a key equal to the send key or to another
 * participant's. A key id other than the call's current one is answered with the typed
 * `staleKeyId` (the page derived it for a generation a rollover has replaced: the leg waits for the
 * rollover and derives again) and nothing is stored. Ids are lowercased ({@link normalizePeer}).
 */
async function addReceiveKey(
  posted: string | undefined,
  raw: ArrayBuffer | undefined,
  keyId: number | null
) {
  if (typeof posted !== 'string' || posted === DIRECT_PEER) {
    self.postMessage({
      type: 'keyError',
      peer: posted,
      detail: 'a receive key without a participant',
    });
    return;
  }
  const peer = normalizePeer(posted);
  const problem = lengthProblem('receive', raw);
  // The call must be KEYED (an id and the digest of its send key are held), not hold a send key
  // right now: a withdrawn send key (`holdSend`) keeps both, and receiving does not need one.
  if (problem || sendKeyId === null || !sendDigest) {
    self.postMessage({ type: 'keyError', peer, detail: problem ?? 'no group keys yet' });
    return;
  }
  if (keyId === null) {
    self.postMessage({ type: 'keyError', peer, detail: 'a receive key without a valid key id' });
    return;
  }
  if (keyId !== sendKeyId) {
    // TYPED, never a prose keyError: the page derived this key for a generation a rollover has
    // replaced (or is about to), which is no failure - the leg waits for the rollover and derives
    // again. Nothing is written: a stale key must never become a receive key.
    console.debug(`[CallWorker] stale receive key id ${keyId} (held ${sendKeyId}) for ${peer}`);
    self.postMessage({ type: 'staleKeyId', peer, keyId, heldKeyId: sendKeyId });
    return;
  }
  const digest = await digestOf(raw!);
  if (digest === sendDigest) {
    self.postMessage({ type: 'keyError', peer, detail: 'the send and receive keys are equal' });
    return;
  }
  for (const [other, keys] of receiveKeys) {
    if (other !== peer && keys.current.digest === digest) {
      self.postMessage({
        type: 'keyError',
        peer,
        detail: 'two participants were given one receive key',
      });
      return;
    }
  }
  receiveKeys.set(peer, {
    current: {
      id: keyId,
      key: await crypto.subtle.importKey('raw', raw!, { name: 'AES-GCM' }, false, ['decrypt']),
      digest,
    },
    previous: null,
    retiredId: null,
    abandonedId: null,
  });
  self.postMessage({ type: 'peerKeyReady', peer });
}

workerScope.onrtctransform = (event: Event) => {
  const transformEvent = event as unknown as TransformEventLike;
  const options = transformEvent.transformer.options;
  const side = options?.side;
  const epoch = options?.epoch;
  // The kind comes from the PAGE, which knows the track (`utils/callFrameAad.ts`): it is
  // authenticated in every frame, so a transform without one forwards nothing rather than guess.
  const mediaKind = callMediaKind(options?.kind);
  // The codec this transform's transceiver is HELD to, from the page (`framesAsVp8`): the frame
  // layout follows it, so it is the same on an engine whose metadata names no codec (WebKit).
  const videoCodec = typeof options?.videoCodec === 'string' ? options.videoCodec : undefined;
  // Whose frames a RECEIVER transform carries (a group call), or the 1:1 slot when it names nobody.
  // Its key is looked up per frame, so a participant keyed after its transform was made opens from
  // the first frame after `peerKeyReady`, and one dropped stops opening at once.
  const peer = typeof options?.peer === 'string' ? normalizePeer(options.peer) : DIRECT_PEER;

  if (side !== 'sender' && side !== 'receiver') {
    self.postMessage({ type: 'warn', detail: `unknown transform side: ${String(side)}` });
  }
  if (!mediaKind) {
    self.postMessage({
      type: 'warn',
      detail: `${String(side)} transform without a media kind (${String(options?.kind)}) - every frame dropped`,
    });
  }
  // The app attaches ONE transformer per sender and ONE per receiver: the per-side count, posted
  // with the first frame's codec, makes a second audio sender transformer (a double attach) visible.
  const id = ++transformerSeq;
  const sideKey = String(side);
  transformersPerSide[sideKey] = (transformersPerSide[sideKey] ?? 0) + 1;
  const sideCount = transformersPerSide[sideKey];
  let firstFrameSeen = false;
  /** Whether this transformer already posted its `inPath` evidence (once, on its first success). */
  let inPathPosted = false;
  /**
   * EVIDENCE that this transformer is in the media path: its first frame encrypted (sender) or
   * decrypted (receiver), posted ONCE per transformer with its epoch, so a rebuilt peer connection
   * earns the screen's "end-to-end encrypted" again from its OWN transforms.
   */
  const postInPath = (kind: CallMediaKind) => {
    if (inPathPosted) return;
    inPathPosted = true;
    self.postMessage({ type: 'inPath', side: sideKey, epoch: epoch ?? 0, mediaKind: kind });
  };
  /**
   * This RECEIVER transformer's decrypt failures while it has decrypted nothing. Reaching
   * `DECRYPT_MISMATCH_FAILURES` is posted ONCE as `undecryptable`: the page decides whether it is a
   * key mismatch (no receiver of the peer connection decrypted anything) or something else.
   */
  let failedUnopened = 0;
  let opened = false;
  const shape = newSenderShape(id);

  const transform = new TransformStream({
    transform: async (frame, controller) => {
      framesIn[sideKey] = (framesIn[sideKey] ?? 0) + 1;
      if (!mediaKind) return;
      const kindKey = framesKey(epoch, sideKey, mediaKind);
      framesInBy[kindKey] = (framesInBy[kindKey] ?? 0) + 1;
      const peerKeys = receiveKeys.get(peer);
      if ((side === 'sender' && !sendKey) || (side === 'receiver' && !peerKeys)) {
        droppedNoKey++;
        if (side === 'receiver') countsOf(peer).droppedNoKey++;
        if (droppedNoKey <= 3 || droppedNoKey % 200 === 0) {
          self.postMessage({ type: 'droppedNoKey', count: droppedNoKey, side: sideKey, peer });
        }
        return;
      }
      try {
        // Read once per frame and shared: each read of a throwing `getMetadata` is a log line.
        const meta =
          !firstFrameSeen || mediaKind === 'video' || (side === 'sender' && mediaKind === 'audio')
            ? frameMetadata(frame)
            : undefined;
        const vp8 = mediaKind === 'video' && framesAsVp8(videoCodec, meta?.mimeType);
        if (mediaKind === 'video' && !vp8) noteUnexpectedVideoCodec(meta?.mimeType, videoCodec);
        if (!firstFrameSeen && meta) {
          firstFrameSeen = true;
          self.postMessage({
            type: 'transformer',
            id,
            side: sideKey,
            count: sideCount,
            mediaKind,
            mimeType: meta.mimeType ?? '?',
            payloadType: meta.payloadType ?? -1,
            transformCodec: videoCodec ?? '-',
          });
        }
        if (side === 'sender') {
          if (mediaKind === 'audio') {
            const payload = new Uint8Array(frame.data);
            const valid = checkOpus(frame, payload, 'sender', meta);
            recordSenderShape(shape, payload, valid, meta?.rtpTimestamp);
          }
          if (!(await encryptFrame(frame, controller, mediaKind, vp8))) return;
          encrypted[mediaKind]++;
          postInPath(mediaKind);
          if (encrypted[mediaKind] === 1 || encrypted[mediaKind] % 300 === 0) {
            self.postMessage({ type: 'encryptOk', count: encrypted[mediaKind], mediaKind });
          }
        } else {
          // Track the first decodable video keyframe arrival: a remote video that
          // never receives a keyframe stays black even though delta frames flow.
          if (mediaKind === 'video' && isVideoKeyframe(frame)) {
            videoKeyframesIn++;
            if (videoKeyframesIn <= 3) {
              self.postMessage({ type: 'videoKeyframeIn', count: videoKeyframesIn });
            }
          }
          // Counted only when it decrypted: a failed frame is `decryptError`, and counting it here
          // too made a wrong-key call log `decryptOk` (measured in Chrome 155, 2026-10-17).
          const outcome = await decryptFrame(frame, controller, mediaKind, vp8, peerKeys!, peer);
          if (outcome === 'failed') countsOf(peer).failed++;
          // A frame naming a key this worker never held is no AES-GCM failure (`byPeer.failed` stays
          // 0), but a receiver that opened nothing and only ever saw such frames is as undecryptable
          // as one whose key is wrong: a peer on another generation must not stay silent forever.
          if (
            (outcome === 'failed' || outcome === 'unknownId') &&
            !opened &&
            ++failedUnopened === DECRYPT_MISMATCH_FAILURES
          ) {
            self.postMessage({
              type: 'undecryptable',
              epoch: epoch ?? 0,
              mediaKind,
              failures: failedUnopened,
              peer,
            });
          }
          if (outcome !== 'opened') return;
          opened = true;
          decrypted[mediaKind]++;
          countsOf(peer).decrypted++;
          postInPath(mediaKind);
          if (decrypted[mediaKind] === 1 || decrypted[mediaKind] % 300 === 0) {
            self.postMessage({ type: 'decryptOk', count: decrypted[mediaKind], mediaKind });
          }
        }
      } catch (e) {
        // To the page, which writes the call log: a worker's console reaches no exported log, and a
        // frame lost here is otherwise lost without a trace. Sampled like a decrypt failure - a
        // transform that throws throws on EVERY frame (50 a second).
        transformErrors++;
        if (transformErrors <= 3 || transformErrors % 100 === 0) {
          self.postMessage({ type: 'transformError', detail: String(e), count: transformErrors });
        }
      }
    },
  });

  void transformEvent.transformer.readable
    .pipeThrough(transform)
    .pipeTo(transformEvent.transformer.writable);
};

/**
 * What this worker has seen since it started, answered on request (`{ type: 'report' }`). WHY
 * (2026-10-19): a Mi 9T logged NO worker line in five calls - no first-frame `encrypting`, no
 * `decrypting` - and nothing could say whether the messages were lost or no frame ever reached
 * the transform. A report the main thread ASKS for separates the three: no answer (the bridge),
 * zero transformers (the engine never handed the worker one), zero frames (handed, never fed).
 */
function workerReport(tag: string) {
  return {
    type: 'report',
    tag,
    transformers: { ...transformersPerSide },
    framesIn: { ...framesIn },
    framesInBy: { ...framesInBy },
    encrypted: { ...encrypted },
    decrypted: { ...decrypted },
    decryptFailures,
    decryptFailuresBy: { ...decryptFailuresBy },
    videoKeyframesIn,
    videoCodecUnexpected,
    videoTooShortSent,
    tooShort,
    tooShortEmpty,
    droppedNoKey,
    byPeer: Object.fromEntries(Object.entries(byPeer).map(([p, c]) => [p, { ...c }])),
    opusInvalid: { ...opusInvalid },
    doubleEncrypted,
    transformErrors,
  };
}

/** True when an encoded video frame is a keyframe (IDR). Browser support varies. */
function isVideoKeyframe(frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame): boolean {
  const f = frame as unknown as {
    type?: string;
    getMetadata?: () => Record<string, unknown> | undefined;
  };
  if (typeof f.type === 'string') return f.type === 'key';
  try {
    return f.getMetadata?.()?.frameType === 'key';
  } catch {
    return false;
  }
}

/**
 * Counts and names a plaintext audio payload that is not an Opus packet (RFC 6716 R1-R7): on the
 * sender BEFORE it is encrypted, on the receiver AFTER it is decrypted. The payload is forwarded
 * unchanged - this is a witness, not a filter: the decoder rejects such a frame itself and NetEq
 * conceals it, and what was missing until 2026-10-19 was knowing WHICH side handed it over (a Mi 9T
 * hearing an iPhone logged NetEq decode errors on 30 % of packets with no way to say). Only a frame
 * whose metadata NAMES `audio/opus` is checked: a RED or CN frame is not an Opus packet by design,
 * and an engine that omits `mimeType` (WebKit may) gives no way to tell one from the other, so it
 * is never accused - that side's witness is silent rather than wrong.
 * Returns whether the payload is a valid Opus packet (or was not checked).
 */
function checkOpus(
  frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
  payload: Uint8Array,
  side: 'sender' | 'receiver',
  knownMeta?: FrameMeta
): boolean {
  // An EMPTY payload is the encoder saying "nothing this frame" (DTX), not a packet: measured in
  // Chrome 155 with usedtx=1, which hands the transform 0-byte frames in every pause.
  if (payload.byteLength === 0) return true;
  const meta = knownMeta ?? frameMetadata(frame);
  if (meta.mimeType?.toLowerCase() !== 'audio/opus') return true;
  if (isValidOpusPacket(payload)) return true;
  const count = ++opusInvalid[side];
  if (count <= 3 || count % 100 === 0) {
    self.postMessage({
      type: 'opusInvalid',
      side,
      count,
      length: payload.byteLength,
      toc: payload[0] ?? -1,
      payloadType: meta.payloadType ?? -1,
    });
  }
  return false;
}

/**
 * A decrypted audio payload that is not Opus: does it decrypt AGAIN with its receive key and the
 * audio additional data? If so the sender applied the transform twice, which is proof, not
 * inference - logged, never undone here.
 */
async function probeDoubleEncryption(clear: Uint8Array, receiveKey: CryptoKey): Promise<void> {
  if (clear.byteLength <= ivLength) return;
  try {
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: clear.slice(0, ivLength),
        additionalData: frameAad('audio', new Uint8Array(0)),
      },
      receiveKey,
      clear.slice(ivLength)
    );
  } catch {
    // The expected answer: the payload is not a second ciphertext under this key.
    return;
  }
  doubleEncrypted++;
  if (doubleEncrypted <= 3 || doubleEncrypted % 100 === 0) {
    self.postMessage({ type: 'doubleEncrypted', count: doubleEncrypted });
  }
}

/** The fields of an encoded frame's metadata the worker reads. */
interface FrameMeta {
  mimeType?: string;
  payloadType?: number;
  rtpTimestamp?: number;
}

/**
 * The frame's metadata, or an empty object on an engine without `getMetadata` or one whose
 * `getMetadata` throws. The witness must never cost a frame: a throw here propagated to the
 * transform's catch, which dropped a sender frame before encryption and, on the receiver, sat
 * inside the decrypt `try` and was reported as an AES failure. So it is caught and logged here.
 */
function frameMetadata(frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame): FrameMeta {
  const f = frame as { getMetadata?: () => FrameMeta };
  if (typeof f.getMetadata !== 'function') return {};
  try {
    return f.getMetadata() ?? {};
  } catch (e) {
    metadataFailures++;
    if (metadataFailures <= 3 || metadataFailures % 100 === 0) {
      self.postMessage({
        type: 'warn',
        detail: `frame getMetadata threw (${metadataFailures} so far): ${String(e)}`,
      });
    }
    return {};
  }
}

/** Hex of the first `ivLength` bytes - an IV's identity in `recentIvs`. */
function ivKey(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < ivLength; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/** Remembers an IV this worker just produced (the last `RECENT_IVS` of them). */
function rememberIv(iv: Uint8Array): void {
  const k = ivKey(iv);
  recentIvs.push(k);
  recentIvSet.add(k);
  if (recentIvs.length > RECENT_IVS) recentIvSet.delete(recentIvs.shift()!);
}

/** Running shape of one sender audio transformer's input - lengths and Opus TOC classes only. */
interface SenderShape {
  id: number;
  frames: number;
  /** Payloads named `audio/opus` that break RFC 6716 R1-R7 (`checkOpus`). */
  notOpus: number;
  /** Frames whose RTP timestamp this transformer had already seen: one frame handed over twice. */
  repeatedTs: number;
  /** Frames starting with an IV this worker produced: its own output, handed back (double pass). */
  ownIv: number;
  recentTs: number[];
  lenMin: number;
  lenMax: number;
  lenSum: number;
  /** Count per TOC class `config << 2 | code` (RFC 6716 section 3.1): mode, bandwidth, frame size. */
  tocClasses: Map<number, number>;
}

function newSenderShape(id: number): SenderShape {
  return {
    id,
    frames: 0,
    notOpus: 0,
    repeatedTs: 0,
    ownIv: 0,
    recentTs: [],
    lenMin: Number.POSITIVE_INFINITY,
    lenMax: 0,
    lenSum: 0,
    tocClasses: new Map(),
  };
}

/**
 * Records one sender audio input. Posts a summary after `SHAPE_FIRST` frames, then every
 * `SHAPE_EVERY` ONLY when an anomaly counter is non-zero, so a clean call logs it once. The TOC
 * byte is the codec's framing (mode, bandwidth, frame size), never the voice; no payload byte
 * leaves the worker. A witness, never a filter: the frame is encrypted and sent as it came.
 */
function recordSenderShape(
  shape: SenderShape,
  payload: Uint8Array,
  validOpus: boolean,
  ts: number | undefined
): void {
  shape.frames++;
  if (!validOpus) shape.notOpus++;
  const len = payload.byteLength;
  shape.lenMin = Math.min(shape.lenMin, len);
  shape.lenMax = Math.max(shape.lenMax, len);
  shape.lenSum += len;
  if (len > 0) {
    const cls = ((payload[0] >> 3) << 2) | (payload[0] & 0x3);
    shape.tocClasses.set(cls, (shape.tocClasses.get(cls) ?? 0) + 1);
  }
  if (len > ivLength && recentIvSet.has(ivKey(payload))) shape.ownIv++;
  if (typeof ts === 'number') {
    if (shape.recentTs.includes(ts)) shape.repeatedTs++;
    shape.recentTs.push(ts);
    if (shape.recentTs.length > RECENT_TS) shape.recentTs.shift();
  }
  const anomalous = shape.notOpus + shape.repeatedTs + shape.ownIv > 0;
  const due = shape.frames === SHAPE_FIRST || (anomalous && shape.frames % SHAPE_EVERY === 0);
  if (!due) return;
  let top = -1;
  let topCount = 0;
  for (const [cls, n] of shape.tocClasses) {
    if (n > topCount) [top, topCount] = [cls, n];
  }
  self.postMessage({
    type: 'senderAudioShape',
    id: shape.id,
    frames: shape.frames,
    notOpus: shape.notOpus,
    repeatedTs: shape.repeatedTs,
    ownIv: shape.ownIv,
    lenMin: shape.lenMin,
    lenMax: shape.lenMax,
    lenAvg: Math.round(shape.lenSum / shape.frames),
    tocClass: top < 0 ? 'none' : `config${top >> 2}/code${top & 0x3}`,
    tocShare: Math.round((100 * topCount) / shape.frames),
  });
}

/**
 * Encrypts one frame with the SEND key as `clear header || IV || AES-GCM(rest)`. The clear header
 * is empty for audio and the VP8 payload header for video (`clearHeaderBytes`); the additional data
 * is the frame's kind followed by that header (`frameAad`), so neither can be altered or swapped
 * unseen. Returns whether a
 * frame was ENCRYPTED: an empty video frame is passed through as it is (it carries nothing, and
 * the receiver passes it the same way), and a non-empty one shorter than its header is dropped -
 * framed whole, the receiver would read its first IV byte as a header and split it elsewhere.
 */
async function encryptFrame(
  frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
  controller: TransformStreamDefaultController,
  mediaKind: CallMediaKind,
  vp8: boolean
): Promise<boolean> {
  const data = new Uint8Array(frame.data);
  const clear = clearHeaderBytes(mediaKind, vp8, data);
  if (mediaKind === 'video' && data.byteLength === 0) {
    controller.enqueue(frame);
    return false;
  }
  if (data.byteLength < clear) {
    videoTooShortSent++;
    if (videoTooShortSent <= 3 || videoTooShortSent % 100 === 0) {
      self.postMessage({
        type: 'warn',
        detail: `sender video frame of ${data.byteLength} byte(s) dropped: shorter than its ${clear}-byte VP8 header (${videoTooShortSent} so far)`,
      });
    }
    return false;
  }
  const header = data.subarray(0, clear);
  const iv = crypto.getRandomValues(new Uint8Array(ivLength));
  // The key and its id are read TOGETHER, before the first await: a rollover that lands while this
  // frame is being sealed cannot give it one generation's key and another's id.
  const key = sendKey!;
  if (sendKeyId !== null) writeKeyId(iv, sendKeyId);
  // The ring is the AUDIO double-encryption probe's window: 30 video IVs a second would flush it.
  if (mediaKind === 'audio') rememberIv(iv);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: frameAad(mediaKind, header) },
    key,
    data.subarray(clear)
  );

  const packed = new Uint8Array(clear + iv.byteLength + ciphertext.byteLength);
  packed.set(header, 0);
  packed.set(iv, clear);
  packed.set(new Uint8Array(ciphertext), clear + ivLength);

  frame.data = packed.buffer;
  controller.enqueue(frame);
  return true;
}

/**
 * Names a video frame not framed as VP8 (`framesAsVp8`), a few times: the codec its metadata named
 * (`?` = none) and the codec its transform was made for (`-` = none known), which together say
 * whether the page or the engine was the reason.
 */
function noteUnexpectedVideoCodec(
  mimeType: string | undefined,
  transformCodec: string | undefined
): void {
  videoCodecUnexpected++;
  if (videoCodecUnexpected <= 3 || videoCodecUnexpected % 300 === 0) {
    self.postMessage({
      type: 'videoCodecUnexpected',
      mimeType: mimeType || '?',
      transformCodec: transformCodec ?? '-',
      count: videoCodecUnexpected,
    });
  }
}

/**
 * What became of one received frame: `opened` (decrypted and forwarded), `skipped` (empty or too
 * short to be one of ours - never a verdict on the key), `failed` (AES-GCM refused it).
 */
type DecryptOutcome = 'opened' | 'skipped' | 'failed' | 'unknownId';

/**
 * Names the key a frame is sealed under (`readKeyId`) and answers the generation of `keys` it
 * selects, or why none: `unknown` (an id this worker never held) or `retired` (the id of the
 * generation dropped once the sender's new key opened). A 1:1 call's keys carry no id: its one key.
 * NEVER A TRIAL: the id is read off the frame, and a frame whose id selects nothing is refused.
 */
function generationFor(
  keys: PeerKeys,
  iv: Uint8Array
): Generation | 'unknown' | 'retired' | 'neverSwitched' {
  if (keys.current.id === null) return keys.current;
  const id = readKeyId(iv);
  if (id === keys.current.id) return keys.current;
  if (keys.previous && id === keys.previous.id) return keys.previous;
  if (id === keys.retiredId) return 'retired';
  return id === keys.abandonedId ? 'neverSwitched' : 'unknown';
}

/**
 * THE EVENT THAT ENDS A ROLLOVER'S OVERLAP: the first frame of `peer` that opened under its CURRENT
 * key proves that sender has switched, and every later frame of it carries the new id. The previous
 * key is dropped there, once, and nothing else drops it (no timer). A frame of the old key still
 * in flight behind that one (the network may reorder) is then refused as `lateRetired` - counted,
 * never a failure. A no-op for a stale record: a rollover that landed while the frame was opening
 * already replaced it.
 */
function retirePrevious(peer: string, keys: PeerKeys): void {
  if (!keys.previous || receiveKeys.get(peer) !== keys) return;
  keys.retiredId = keys.previous.id;
  keys.previous = null;
  self.postMessage({ type: 'previousKeyRetired', peer, keyId: keys.current.id });
}

/**
 * Decrypts one frame with its sender's RECEIVE key (`clear header || IV || ciphertext`, see `encryptFrame`)
 * and forwards it with its header put back.
 */
async function decryptFrame(
  frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
  controller: TransformStreamDefaultController,
  mediaKind: CallMediaKind,
  vp8: boolean,
  keys: PeerKeys,
  peer: string
): Promise<DecryptOutcome> {
  const data = new Uint8Array(frame.data);
  // An empty video frame was passed through by the sender (`encryptFrame`): passed on the same way.
  if (mediaKind === 'video' && data.byteLength === 0) {
    controller.enqueue(frame);
    return 'skipped';
  }
  // The receiver reads the SAME clear first byte the sender read, under the same transform codec,
  // so both find the same length whatever either engine's metadata says.
  const clear = clearHeaderBytes(mediaKind, vp8, data);
  if (data.byteLength < clear + ivLength) {
    // Cannot be one of ours (every encrypted frame is header + IV + tag, 28 bytes at least): dropped,
    // and COUNTED - this branch was silent until 2026-10-19. An EMPTY frame carries nothing (Chrome
    // hands the receiver a few per call, measured 18-39 in the rig): it is counted in the report
    // only. A NON-empty one is something else on the wire and is named.
    tooShort++;
    if (data.byteLength === 0) {
      tooShortEmpty++;
      return 'skipped';
    }
    const nonEmpty = tooShort - tooShortEmpty;
    if (nonEmpty <= 3 || nonEmpty % 100 === 0) {
      self.postMessage({
        type: 'warn',
        detail: `receiver ${mediaKind} frame of ${data.byteLength} byte(s) dropped: shorter than its clear header and an IV (${nonEmpty} so far)`,
      });
    }
    return 'skipped';
  }

  const header = data.slice(0, clear);
  const iv = data.slice(clear, clear + ivLength);
  const ciphertext = data.slice(clear + ivLength);

  const generation = generationFor(keys, iv);
  if (typeof generation === 'string') {
    const counts = countsOf(peer);
    if (generation === 'retired') {
      counts.lateRetired++;
      return 'skipped';
    }
    if (generation === 'neverSwitched') {
      counts.neverSwitched++;
      return 'unknownId';
    }
    counts.unknownKeyId++;
    if (counts.unknownKeyId <= 3 || counts.unknownKeyId % 200 === 0) {
      // WHICH ids, never a key: the page's log can say "this member's frames name an epoch we
      // have not reached" (a commit still on its way here) from "an old build" (a random id).
      self.postMessage({
        type: 'unknownKeyId',
        peer,
        keyId: readKeyId(iv),
        held: [keys.current.id, keys.previous?.id ?? null],
        count: counts.unknownKeyId,
        mediaKind,
      });
    }
    return 'unknownId';
  }
  const receiveKey = generation.key;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: frameAad(mediaKind, header) },
      receiveKey,
      ciphertext
    );
    if (mediaKind === 'audio') {
      const clearAudio = new Uint8Array(plaintext);
      if (!checkOpus(frame, clearAudio, 'receiver'))
        await probeDoubleEncryption(clearAudio, receiveKey);
      frame.data = plaintext;
    } else {
      const out = new Uint8Array(clear + plaintext.byteLength);
      out.set(header, 0);
      out.set(new Uint8Array(plaintext), clear);
      frame.data = out.buffer;
    }
    controller.enqueue(frame);
    if (generation === keys.current) retirePrevious(peer, keys);
    return 'opened';
  } catch (e) {
    decryptFailures++;
    decryptFailuresBy[mediaKind]++;
    if (decryptFailures <= 3 || decryptFailures % 100 === 0) {
      const detail = String(e);
      self.postMessage({ type: 'decryptError', detail, count: decryptFailures, mediaKind });
    }
    return 'failed';
  }
}
