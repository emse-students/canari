import type { PackedRoute } from './packed-body';
import {
  COMMIT_CHARS_PER_ENTRY,
  COMMIT_FIXED_CHARS,
  COMMIT_FIXED_LEAVES,
  COMMIT_LEAVES_PER_ENTRY,
  COMMIT_LISTS,
  MAX_COMMIT_LIST_ENTRIES,
} from './commit-ceiling';

/**
 * The routes of this app that may carry a packed body (packed-body.ts): the foreground MLS commit
 * only (`submitCommit`).
 *
 * The caps are DERIVED from the commit gate's own ceiling (`MAX_COMMIT_LIST_ENTRIES` in
 * commit-ceiling.ts, enforced by `assertCommitListCeiling` in `validateCommit`): the worst body the
 * gate would accept is the three lists (`admits`, `removes`, `excludeDeviceIds`) at the ceiling plus
 * a fixed part (the proto and the group info, two long base64 leaves). A body above that is refused
 * here before it is parsed, and a body under it but with one list over the ceiling by the gate. The
 * 10 MB body-parser limit still holds above both.
 */
export const PACKED_ROUTES: readonly PackedRoute[] = [
  {
    method: 'POST',
    path: /^\/api\/mls\/commit$/,
    maxLeaves: MAX_COMMIT_LIST_ENTRIES * COMMIT_LEAVES_PER_ENTRY + COMMIT_FIXED_LEAVES,
    maxChars:
      MAX_COMMIT_LIST_ENTRIES * COMMIT_LISTS.length * COMMIT_CHARS_PER_ENTRY + COMMIT_FIXED_CHARS,
  },
];
