import { error } from '@sveltejs/kit';

/**
 * The CanaQuiz game screens on invented players (`src/test/canaquizPreview`), for screenshots and design
 * review: `vite dev` only - every build answers 404, and the preview's code is not in the bundle.
 */
export function load(): void {
  if (!import.meta.env.DEV) error(404, 'Not found');
}
