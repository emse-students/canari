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
  postMessage: (job: ParseJob) => void;
  terminate: () => void;
}

/** Parses `job` off the interface thread. Rejects when the worker cannot start or fails. */
export function parseOffThread(
  job: ParseJob,
  spawn: () => ParseWorkerLike = () => new IcsParserWorker() as unknown as ParseWorkerLike
): Promise<ParseJobResult[]> {
  Log.d('timetable', `parsing ${job.files.length} file(s) in a worker`);
  return new Promise<ParseJobResult[]>((resolve, reject) => {
    const worker = spawn();
    worker.onmessage = (event) => {
      worker.terminate();
      if (event.data.ok) resolve(event.data.results);
      else reject(new Error('the parse worker reported a failure'));
    };
    worker.onerror = (event) => {
      worker.terminate();
      Log.w('timetable', `the parse worker failed to run: ${event.message}`);
      reject(new Error('the parse worker failed'));
    };
    worker.postMessage(job);
  });
}
