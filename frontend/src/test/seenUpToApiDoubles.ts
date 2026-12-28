import { vi } from 'vitest';

/**
 * The two "seen up to" calls the posts page makes at mount (`lib/posts/seenUpTo.ts`), as quiet doubles
 * for a page test's `vi.mock('$lib/posts/api', ...)`: spread them into the factory so the page never
 * reaches the network (`noRealNetwork.ts` refuses it). The server has no date yet and echoes a write.
 */
export const seenUpToApiDoubles = {
  getSeenUpTo: vi.fn(() => Promise.resolve({ seenUpTo: null })),
  advanceSeenUpTo: vi.fn((seenUpTo: number) => Promise.resolve({ seenUpTo })),
};
