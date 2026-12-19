/**
 * The page's side of the ICS parse: posts a job to a dedicated Web Worker, answers its reply, and
 * ends the worker. One worker per opening, terminated the moment it has answered or failed: there
 * is no pool to keep and nothing to time out, since the parse ends by its own work budget.
 */
import IcsParserWorker from './icsParser.worker?worker';
import { Log } from '$lib/utils/Log';
import type { ParseJob, ParseJobResult, ParseReply } from './icsParseJob';

/** The part of a `Worker` the client uses; a test hands a stand-in. */
export interface ParseWorkerLike {
  onmessage: ((event: MessageEvent<ParseReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage: (job: ParseJob) => void;
  terminate: () => void;
}

/**
 * Parses `job` off the interface thread. Rejects when the worker cannot start, fails, or answers
 * something that cannot be read; ends the worker in every case, and when `signal` fires (the caller
 * went away: the screen closed, a newer opening replaced this one).
 */
export function parseOffThread(
  job: ParseJob,
  spawn: () => ParseWorkerLike = () => new IcsParserWorker() as unknown as ParseWorkerLike,
  signal?: AbortSignal
): Promise<ParseJobResult[]> {
  Log.d('timetable', `parsing ${job.files.length} file(s) in a worker`);
  return new Promise<ParseJobResult[]>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('the parse was abandoned'));
      return;
    }
    const worker = spawn();
    const end = (): void => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    const onAbort = (): void => {
      end();
      Log.d('timetable', 'the caller went away, parse worker ended');
      reject(new Error('the parse was abandoned'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event) => {
      end();
      if (event.data.ok) resolve(event.data.results);
      else reject(new Error('the parse worker reported a failure'));
    };
    worker.onerror = (event) => {
      end();
      Log.w('timetable', `the parse worker failed to run: ${event.message}`);
      reject(new Error('the parse worker failed'));
    };
    worker.onmessageerror = () => {
      end();
      Log.w('timetable', 'the parse worker answered a message that could not be read');
      reject(new Error('the parse worker answer was unreadable'));
    };
    worker.postMessage(job);
  });
}
