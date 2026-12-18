import type { ValidationPipeOptions } from '@nestjs/common';

/**
 * The options of the global `ValidationPipe`, in ONE place: `main.ts` installs them and the specs
 * that judge a DTO as production judges it import them, so the two cannot drift.
 */
export const GLOBAL_VALIDATION_PIPE_OPTIONS: ValidationPipeOptions = {
  whitelist: true,
  transform: true,
};
