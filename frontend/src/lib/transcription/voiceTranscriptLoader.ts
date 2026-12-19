/**
 * The switch as the build sees it: `vite.config.js` reads `VOICE_TRANSCRIPTION_COMPILED` from
 * `src/lib/features.ts` (the one place it is written) and defines this literal, which the bundler
 * folds. An imported constant is not folded across modules, so the block, its worker and the speech
 * runtime were emitted while the switch was off.
 */
declare const __VOICE_TRANSCRIPTION_COMPILED__: boolean;

/**
 * The transcript block, loaded on demand, or `null` while the feature is not compiled in. With the
 * switch off the dynamic import is dead code and the block, its worker and the speech runtime are not
 * in the build (`scripts/check-transcription-chunks.mjs` asserts it).
 */
export const loadVoiceTranscript:
  | (() => Promise<typeof import('$lib/components/messages/VoiceTranscript.svelte')>)
  | null = __VOICE_TRANSCRIPTION_COMPILED__
  ? () => import('$lib/components/messages/VoiceTranscript.svelte')
  : null;

/**
 * The transcript erasure's wiring, loaded at the start of the app, or `null` while the feature is not
 * compiled in. It is bound at the start and not at the first transcript block, so a note deleted
 * before any block mounted still takes its stored text with it.
 */
export const loadTranscriptErasure:
  | (() => Promise<typeof import('./transcriptErasureWiring')>)
  | null = __VOICE_TRANSCRIPTION_COMPILED__ ? () => import('./transcriptErasureWiring') : null;
