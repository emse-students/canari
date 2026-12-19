import type {
  TranscribeEvent,
  TranscribeFault,
  TranscribeRequest,
  TranscribeStage,
} from './whisperProtocol';

/** The surface of a Web Worker this client uses: what a test stands in for. */
export interface TranscribeWorkerLike {
  onmessage: ((event: MessageEvent<TranscribeEvent>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage: (message: TranscribeRequest, transfer: Transferable[]) => void;
  terminate: () => void;
}

/** Every way a run ends without text, typed. `aborted` is the user's own cancel. */
export type TranscribeRunFault = TranscribeFault | 'aborted' | 'unsupported';

/** The failure of {@link transcribeSamples}. */
export class TranscribeRunError extends Error {
  constructor(
    readonly fault: TranscribeRunFault,
    detail: string
  ) {
    super(detail);
    this.name = 'TranscribeRunError';
  }
}

/** What a run reports on the way. */
export interface TranscribeCallbacks {
  onStage?: (stage: TranscribeStage) => void;
  onProgress?: (chunksDone: number, chunksTotal: number) => void;
  /** The text written so far, whole, after each finished chunk. */
  onPartial?: (text: string) => void;
}

/**
 * Runs one transcription in a fresh worker and ends it afterwards, success or not: the worker's
 * death is what frees the model's memory, and `signal` aborts by the same call. The samples are
 * transferred to the worker, so the caller must not read them after this call.
 */
export function transcribeSamples(
  samples: Float32Array<ArrayBuffer>,
  language: string,
  options: TranscribeCallbacks & {
    signal?: AbortSignal;
    createWorker: () => TranscribeWorkerLike;
  }
): Promise<string> {
  console.debug('[transcription] run starts', { samples: samples.length, language });
  return new Promise<string>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new TranscribeRunError('aborted', 'aborted before start'));
      return;
    }
    let worker: TranscribeWorkerLike;
    try {
      worker = options.createWorker();
    } catch (err) {
      console.warn('[transcription] no worker could be created', err);
      reject(
        err instanceof TranscribeRunError ? err : new TranscribeRunError('unsupported', 'no worker')
      );
      return;
    }
    let settled = false;
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      settle();
    };
    const onAbort = () => {
      console.debug('[transcription] run cancelled');
      finish(() => reject(new TranscribeRunError('aborted', 'cancelled')));
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event) => {
      const message = event.data;
      if (message.type === 'stage') options.onStage?.(message.stage);
      else if (message.type === 'progress')
        options.onProgress?.(message.chunksDone, message.chunksTotal);
      else if (message.type === 'partial') options.onPartial?.(message.text);
      else if (message.type === 'done') finish(() => resolve(message.text));
      else if (message.type === 'error') {
        console.warn('[transcription] run failed', message.fault, message.detail);
        finish(() => reject(new TranscribeRunError(message.fault, message.detail)));
      }
    };
    worker.onerror = (event) => {
      console.error('[transcription] the worker crashed', event.message);
      finish(() => reject(new TranscribeRunError('runtime', 'worker crashed')));
    };
    worker.postMessage({ type: 'run', samples, language }, [samples.buffer]);
  });
}
