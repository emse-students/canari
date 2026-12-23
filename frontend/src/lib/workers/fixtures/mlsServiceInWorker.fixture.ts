/**
 * What `workerMlsService.test.ts` runs INSIDE a worker thread: the real `WebMlsService` class, built
 * with the inline page workers exactly as the browser-wide MLS worker builds it, opening a gateway
 * socket and closing it. Not part of the app: no import
 * graph reaches it, and the worker inventory (`workerScope.test.ts`) reads `?worker` imports only.
 */
import { WebMlsService } from '$lib/services/WebMlsService';
import { inlinePageWorkers } from '$lib/mls-client/mlsInlineWorkers';
import { aliasWindowToGlobal } from '$lib/mls-client/workerWindowAlias';
import { createWorkerServiceEnvironment } from '$lib/mls-client/mlsHost/workerServiceEnvironment';
import type { MlsHostEffect } from '$lib/mls-client/mlsHost/mlsHostProtocol';

/** What the thread reports back; every field is a fact read in the worker scope. */
export interface WorkerRunReport {
  noDocument: boolean;
  noLocalStorage: boolean;
  noWindowBeforeAlias: boolean;
  wsOpenedAfterConnect: boolean;
  wsClosedAfterPause: boolean;
  socketsOpened: number;
  /** What the service asked its (worker) environment for while it ran, as the tabs would be told. */
  effects: MlsHostEffect[];
}

/** Runs the scenario; any throw is the thread's failure verdict, with its stack. */
export async function run(): Promise<WorkerRunReport> {
  const noDocument = typeof document === 'undefined';
  const noLocalStorage = typeof localStorage === 'undefined';
  const noWindowBeforeAlias = typeof window === 'undefined';
  aliasWindowToGlobal();

  // Built WITH the worker's own environment, exactly as the worker entry builds it.
  const effects: MlsHostEffect[] = [];
  const environment = createWorkerServiceEnvironment(
    (effect) => effects.push(effect),
    () => undefined
  );
  const service = new WebMlsService(environment, inlinePageWorkers());
  const fence = service.socketFence();
  await service.connect('token', fence);
  const wsOpenedAfterConnect = service.isWsOpen();
  service.pauseSocket();
  const wsClosedAfterPause = !service.isWsOpen();

  // A notice the service owes the member: it reaches the environment as a KEY, never a sentence.
  (service as unknown as { tellMemberThisPageEnded(): void }).tellMemberThisPageEnded();

  service.destroy();
  return {
    noDocument,
    noLocalStorage,
    noWindowBeforeAlias,
    wsOpenedAfterConnect,
    wsClosedAfterPause,
    socketsOpened: (globalThis as { __socketsOpened?: number }).__socketsOpened ?? 0,
    effects,
  };
}
