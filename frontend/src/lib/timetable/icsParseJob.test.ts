import { describe, expect, it, vi } from 'vitest';
import { parseOffThread, type ParseWorkerLike } from './icsParseClient';
import { runParseJob, type ParseJob, type ParseReply } from './icsParseJob';

const ICS = [
  'BEGIN:VCALENDAR',
  'BEGIN:VEVENT',
  'UID:1',
  'DTSTART:20261214T080000Z',
  'DTEND:20261214T100000Z',
  'SUMMARY:Algebre',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');
const job: ParseJob = {
  files: [
    { linkId: 'a', ics: ICS },
    { linkId: 'b', ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' },
  ],
  from: Date.parse('2026-12-01T00:00:00Z'),
  to: Date.parse('2027-01-01T00:00:00Z'),
};

describe('runParseJob', () => {
  it('parses every file of a job for its window, each against its own budget', () => {
    const results = runParseJob(job);
    expect(results.map((r) => r.linkId)).toEqual(['a', 'b']);
    expect(results[0].parsed.events.map((e) => e.title)).toEqual(['Algebre']);
    expect(results[1].parsed.events).toEqual([]);
  });
});

/** A worker stand-in that answers `reply` once a job is posted, and records its termination. */
function fakeWorker(reply: (job: ParseJob) => ParseReply | Error): ParseWorkerLike & {
  terminate: ReturnType<typeof vi.fn>;
} {
  const worker = {
    onmessage: null as ParseWorkerLike['onmessage'],
    onerror: null as ParseWorkerLike['onerror'],
    onmessageerror: null as ParseWorkerLike['onmessageerror'],
    terminate: vi.fn(),
    postMessage(posted: ParseJob) {
      const answer = reply(posted);
      queueMicrotask(() => {
        if (answer instanceof Error) worker.onerror?.({ message: answer.message } as ErrorEvent);
        else worker.onmessage?.({ data: answer } as MessageEvent<ParseReply>);
      });
    },
  };
  return worker;
}

describe('parseOffThread', () => {
  it('posts the job to a worker, resolves with its results and ends the worker', async () => {
    const worker = fakeWorker((posted) => ({ ok: true, results: runParseJob(posted) }));
    const results = await parseOffThread(job, () => worker);
    expect(results[0].parsed.events).toHaveLength(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects, and still ends the worker, when the worker reports a failure', async () => {
    const worker = fakeWorker(() => ({ ok: false }));
    await expect(parseOffThread(job, () => worker)).rejects.toThrow('failure');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects, and still ends the worker, when the worker cannot run', async () => {
    const worker = fakeWorker(() => new Error('script error'));
    await expect(parseOffThread(job, () => worker)).rejects.toThrow('failed');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects, and ends the worker, when its answer cannot be deserialised', async () => {
    const worker = fakeWorker(() => ({ ok: false }));
    worker.postMessage = () => queueMicrotask(() => worker.onmessageerror?.({} as MessageEvent));
    await expect(parseOffThread(job, () => worker)).rejects.toThrow('unreadable');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('ends the worker when the caller goes away, and never starts one for a caller already gone', async () => {
    const worker = fakeWorker(() => ({ ok: true, results: [] }));
    worker.postMessage = () => undefined; // never answers
    const abort = new AbortController();
    const parsing = parseOffThread(job, () => worker, abort.signal);
    abort.abort();
    await expect(parsing).rejects.toThrow('abandoned');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    const spawn = vi.fn(() => worker);
    await expect(parseOffThread(job, spawn, abort.signal)).rejects.toThrow('abandoned');
    expect(spawn).not.toHaveBeenCalled();
  });
});
