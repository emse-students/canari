import { VOICE_TRANSCRIPTION_COMPILED } from '$lib/features';

/**
 * The transcript block, loaded on demand, or `null` while the feature is not compiled in. The ternary
 * on the constant sits at MODULE level so the bundler folds it: with the switch off the dynamic import
 * is dead code and the block, its worker and the speech runtime are not in the build
 * (`scripts/check-transcription-chunks.mjs` asserts it).
 */
export const loadVoiceTranscript:
  | (() => Promise<typeof import('$lib/components/messages/VoiceTranscript.svelte')>)
  | null = VOICE_TRANSCRIPTION_COMPILED
  ? () => import('$lib/components/messages/VoiceTranscript.svelte')
  : null;
