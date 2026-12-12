import type { PackedRoute } from './packed-body';

/**
 * The routes of this app that may carry a packed body (packed-body.ts): the foreground MLS commit
 * only (`submitCommit`). Its DTO has no declared ceiling on `admits`, so the cap is a policy number
 * far above a real commit (the 10 MB body limit bounds the rest).
 */
export const PACKED_ROUTES: readonly PackedRoute[] = [
  { method: 'POST', path: /^\/api\/mls\/commit$/, maxLeaves: 20_000 },
];
