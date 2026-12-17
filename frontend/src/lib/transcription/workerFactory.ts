import VoiceTranscribeWorker from '../workers/voiceTranscribe.worker?worker';
import type { TranscribeWorkerLike } from './transcriber';

/** The production worker: a module worker of the app's own bundle (the CSP allows `worker-src 'self'`). */
export function createVoiceTranscribeWorker(): TranscribeWorkerLike {
  return new VoiceTranscribeWorker() as unknown as TranscribeWorkerLike;
}
