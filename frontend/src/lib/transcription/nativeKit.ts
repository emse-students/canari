import { Channel, invoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import { speechCommand } from '$lib/services/speechCommands';
import {
  TranscriptionKitError,
  type KitProgress,
  type KitStatus,
  type TranscriptionKitFault,
} from './assetStore';

/** The plugin's IPC, injectable so a test states what the phone answered. */
export type KitInvoke = (
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions
) => Promise<unknown>;

const FAULTS: readonly TranscriptionKitFault[] = [
  'aborted',
  'unsupported',
  'unreachable',
  'not-found',
  'integrity',
  'storage',
];

/** A progress report as the plugin's channel sends it. */
interface WireProgress {
  loadedBytes?: unknown;
  totalBytes?: unknown;
}

/**
 * Reads the plugin's answer to a kit command: no `fault` is success, a named one is thrown as the web
 * kit's own typed error (so the page's sentences are the same on both paths), and a fault nobody named
 * is `unsupported`, logged as an error, never a guess.
 */
export function readKitAnswer(raw: unknown): void {
  const answer = raw as { fault?: unknown } | null;
  if (answer === null || typeof answer !== 'object') {
    console.error('[transcription] the kit command answered with an unknown shape');
    throw new TranscriptionKitError('unsupported', null, 'unknown answer shape');
  }
  if (answer.fault === null || answer.fault === undefined) return;
  const fault = FAULTS.find((f) => f === answer.fault);
  if (fault) throw new TranscriptionKitError(fault, null, `the phone kit failed: ${fault}`);
  console.error('[transcription] the kit command named a fault this build does not know');
  throw new TranscriptionKitError('unsupported', null, 'unknown fault');
}

/** Reads the status the plugin answers: three numbers and a flag, or a typed failure. */
export function readKitStatus(raw: unknown): KitStatus {
  const s = raw as { ready?: unknown; missingBytes?: unknown; storedBytes?: unknown } | null;
  if (
    s !== null &&
    typeof s === 'object' &&
    typeof s.ready === 'boolean' &&
    typeof s.missingBytes === 'number' &&
    typeof s.storedBytes === 'number'
  ) {
    return {
      ready: s.ready,
      missing: [],
      missingBytes: s.missingBytes,
      storedBytes: s.storedBytes,
    };
  }
  console.error('[transcription] the kit status had an unknown shape');
  throw new TranscriptionKitError('unsupported', null, 'unknown status shape');
}

/** What this module needs from Tauri, replaceable by a test. */
export interface KitIpc {
  call: KitInvoke;
  /** A channel the plugin reports progress on. */
  progressChannel: (onMessage: (message: unknown) => void) => unknown;
}

const productionIpc: KitIpc = {
  call: invoke,
  progressChannel: (onMessage) => {
    const channel = new Channel<unknown>();
    channel.onmessage = onMessage;
    return channel;
  },
};

/** What is installed on the phone for `language`, and what is still to fetch. */
export async function nativeKitStatus(
  language: string,
  ipc: KitIpc = productionIpc
): Promise<KitStatus> {
  console.debug('[transcription] asking the phone for its kit status', { language });
  return readKitStatus(await ipc.call(speechCommand('speechKitStatus'), { language }));
}

/**
 * Has the phone download the pack of `language` from `origin` (the plugin refuses any host but the
 * estate's own, and checks every file's size and SHA-256 before keeping it). A cancel asks the plugin
 * to stop at its next chunk; the answer then carries the `aborted` fault, which the flow ends quietly.
 */
export async function nativeKitDownload(
  options: {
    language: string;
    origin: string;
    onProgress: (progress: KitProgress) => void;
    signal: AbortSignal;
  },
  ipc: KitIpc = productionIpc
): Promise<void> {
  const { language, origin, onProgress, signal } = options;
  console.debug('[transcription] the phone kit download starts', { language });
  const channel = ipc.progressChannel((message) => {
    const p = message as WireProgress | null;
    if (p && typeof p.loadedBytes === 'number' && typeof p.totalBytes === 'number') {
      onProgress({ loadedBytes: p.loadedBytes, totalBytes: p.totalBytes });
    } else {
      console.warn('[transcription] a kit progress report had an unknown shape');
    }
  });
  const cancel = () => {
    console.debug('[transcription] cancelling the phone kit download');
    ipc.call(speechCommand('speechKitCancel')).catch((err: unknown) => {
      console.warn('[transcription] the cancel could not be delivered', err);
    });
  };
  if (signal.aborted) throw new TranscriptionKitError('aborted', null, 'aborted before start');
  signal.addEventListener('abort', cancel, { once: true });
  try {
    readKitAnswer(
      await ipc.call(speechCommand('speechKitDownload'), {
        language,
        origin,
        onProgress: channel,
      })
    );
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

/** Deletes the phone's kit, every language. */
export async function nativeKitRemove(ipc: KitIpc = productionIpc): Promise<void> {
  console.debug('[transcription] removing the phone kit');
  readKitAnswer(await ipc.call(speechCommand('speechKitRemove')));
}
