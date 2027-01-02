/**
 * THE "X LEFT" LINE DRAWN FROM THE SERVER'S FACT (RM-8, owner 2027-01-02).
 *
 * A leave made with no network loses its signed `memberLeft` frame for good: it must be encrypted
 * with state the leave then drops. The delivery service records such a self-leave (`GroupDeparture`)
 * and names it beside the group's roster; every member draws the line from it. The row takes the
 * notice's own message id, so a member who did receive the signed frame already holds it. The line
 * rests on the server's word, not on a signature.
 */
import type { IStorage } from '$lib/db/types';
import type { GroupDeparture } from '$lib/mls-client/mlsDeliveryApi';
import type { AddMessageToChatOptions } from '$lib/types';
import { SYSTEM_SENDER_ID } from '$lib/utils/chat/messageOrder';
import { memberLeftContent } from '$lib/utils/chat/visibleNotices';

/** What drawing a departure needs from the session. */
export interface DepartureNoticeDeps {
  storage: IStorage | null | undefined;
  userId: string;
  deviceKeyB64: string;
  addMessageToChat: (
    senderId: string,
    content: string,
    contactName: string,
    options?: AddMessageToChatOptions
  ) => Promise<void>;
  log: (msg: string) => void;
}

/**
 * Writes the line of every departure of `groupId` this device does not hold yet. Safe to call at
 * every connection: a held row is skipped, and one departure failing does not cost the others.
 */
export async function drawDepartureNotices(
  deps: DepartureNoticeDeps,
  groupId: string,
  departures: readonly GroupDeparture[]
): Promise<void> {
  const short = groupId.slice(0, 8);
  for (const departure of departures) {
    // Our own departure draws nothing, as on the live path.
    if (departure.userId.toLowerCase() === deps.userId.toLowerCase()) continue;
    try {
      const held = await deps.storage?.getMessage(groupId, departure.noticeId, deps.deviceKeyB64);
      if (held) continue;
      deps.log(
        `[DEPARTED] ${short}... ${departure.userId.slice(0, 8)} left and no notice is held - drawn from the server's record`
      );
      await deps.addMessageToChat(
        SYSTEM_SENDER_ID,
        await memberLeftContent(departure.userId),
        groupId,
        {
          isSystem: true,
          messageId: departure.noticeId,
          timestamp: new Date(departure.leftAt),
          serverTimestamp: departure.leftAt,
          soleWriter: true,
        }
      );
    } catch (e) {
      deps.log(
        `[DEPARTED] ${short}... departure ${departure.noticeId.slice(0, 8)} not drawn: ${String(e)} - the next connection tries again`
      );
    }
  }
}
