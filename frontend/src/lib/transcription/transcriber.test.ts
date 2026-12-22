import { describe, expect, it, vi } from 'vitest';
import { TranscribeRunError, transcribeSamples, type TranscribeWorkerLike } from './transcriber';
import type { TranscribeEvent, TranscribeRequest } from './whisperProtocol';

/** A worker that records what it is sent and lets the test speak for it. */
function fakeWorker() {
  const worker = {
    onmessage: null,
    onerror: null,
    terminated: 0,
    sent: [] as TranscribeRequest[],
    postMessage(message: TranscribeRequest) {
      this.sent.push(message);
    },
    terminate() {
      this.terminated++;
    },
    say(event: TranscribeEvent) {
      (this.onmessage as ((e: MessageEvent<TranscribeEvent>) => void) | null)?.({
        data: event,
      } as MessageEvent<TranscribeEvent>);
    },
    crash() {
      (this.onerror as ((e: ErrorEvent) => void) | null)?.({ message: 'boom' } as ErrorEvent);
    },
  };
  return worker as typeof worker & TranscribeWorkerLike;
}

const samples = () => new Float32Array(160) as Float32Array<ArrayBuffer>;

describe('transcribeSamples', () => {
  it('hands the samples over, relays stage and progress, resolves with the text and ends the worker', async () => {
    const worker = fakeWorker();
    const stages: string[] = [];
    const progress: number[][] = [];
    const partials: string[] = [];
    const run = transcribeSamples(samples(), 'fr', {
      createWorker: () => worker,
      onStage: (s) => stages.push(s),
      onProgress: (d, t) => progress.push([d, t]),
      onPartial: (t) => partials.push(t),
    });
    expect(worker.sent[0]).toMatchObject({ type: 'run', language: 'fr' });
    worker.say({ type: 'stage', stage: 'loading' });
    worker.say({ type: 'stage', stage: 'transcribing' });
    worker.say({ type: 'progress', chunksDone: 1, chunksTotal: 2 });
    worker.say({ type: 'partial', text: 'bon' });
    worker.say({ type: 'done', text: 'bonjour' });
    await expect(run).resolves.toBe('bonjour');
    expect(partials).toEqual(['bon']);
    expect(stages).toEqual(['loading', 'transcribing']);
    expect(progress).toEqual([[1, 2]]);
    expect(worker.terminated).toBe(1);
  });

  it('a cancel kills the worker at once and ends as aborted', async () => {
    const worker = fakeWorker();
    const controller = new AbortController();
    const run = transcribeSamples(samples(), 'fr', {
      createWorker: () => worker,
      signal: controller.signal,
    });
    controller.abort();
    await expect(run).rejects.toMatchObject({ fault: 'aborted' });
    expect(worker.terminated).toBe(1);
    // A late message from the dying worker changes nothing.
    worker.say({ type: 'done', text: 'late' });
    expect(worker.terminated).toBe(1);
  });

  it('never starts a worker for a signal already aborted', async () => {
    const createWorker = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(
      transcribeSamples(samples(), 'fr', { createWorker, signal: controller.signal })
    ).rejects.toMatchObject({ fault: 'aborted' });
    expect(createWorker).not.toHaveBeenCalled();
  });

  it('types a failure the worker reports, and a crash of the worker itself', async () => {
    const reported = fakeWorker();
    const first = transcribeSamples(samples(), 'fr', { createWorker: () => reported });
    reported.say({ type: 'error', fault: 'kit-missing', detail: 'kit not stored' });
    await expect(first).rejects.toMatchObject({ fault: 'kit-missing' });
    expect(reported.terminated).toBe(1);

    const crashed = fakeWorker();
    const second = transcribeSamples(samples(), 'fr', { createWorker: () => crashed });
    crashed.crash();
    await expect(second).rejects.toBeInstanceOf(TranscribeRunError);
    expect(crashed.terminated).toBe(1);
  });

  it('says unsupported when no worker can be created', async () => {
    await expect(
      transcribeSamples(samples(), 'fr', {
        createWorker: () => {
          throw new Error('no Worker');
        },
      })
    ).rejects.toMatchObject({ fault: 'unsupported' });
  });
});
