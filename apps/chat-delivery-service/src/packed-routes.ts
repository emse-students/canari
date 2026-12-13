import type { PackedRoute } from './packed-body';

/**
 * The routes of this app that may carry a packed body (packed-body.ts): the foreground MLS commit
 * only (`submitCommit`).
 *
 * NOTHING BOUNDS `admits` (`ValidateCommitBody` in messaging.service.ts), `removes` or
 * `excludeDeviceIds`: no DTO and no validator caps them, so there is no ceiling to derive these
 * numbers from (backlog entry p2-mls-commit-admits-has-no-ceiling). They are chosen, not derived:
 * 20000 leaves (a commit admits devices as 2-leaf objects, so thousands of devices, far past any
 * group) and 4 MB of text (the commit proto and the group info are two long base64 leaves, a few
 * hundred KB for a large group; 4 MB leaves an order of magnitude). The 10 MB body-parser limit
 * still holds above them.
 */
export const PACKED_ROUTES: readonly PackedRoute[] = [
  { method: 'POST', path: /^\/api\/mls\/commit$/, maxLeaves: 20_000, maxChars: 4_000_000 },
];
