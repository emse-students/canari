import { BoundedArray } from '../common/loose-body';

/** The ids a "seen" marking may carry: the WAF ceiling, above the handler's own bound (500). */
export const ADMIN_QUEUE_SEEN_BODY_IDS_MAX = 1000;

/** `{ ids }`: the items an admin saw in a queue; the handler keeps `ADMIN_QUEUE_IDS_INVALID`. */
export class AdminQueueSeenBodyDto {
  @BoundedArray(ADMIN_QUEUE_SEEN_BODY_IDS_MAX)
  ids?: unknown;
}
