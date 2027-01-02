/**
 * THE "X LEFT" LINE DRAWN FROM THE SERVER'S FACT (RM-8, owner 2027-01-02).
 *
 * A leave made with no network loses its signed `memberLeft` frame for good: it must be encrypted
 * with state the leave then drops. The delivery service records such a self-leave (`GroupDeparture`)
 * and names it beside the group's roster; every member draws the line from it. The row takes the
 * notice's own message id, so a member who did receive the signed frame already holds it. The line
 * rests on the server's word, not on a signature.
 *
 * A LINE DRAWN ONCE IS REMEMBERED (`ACCOUNT_KEY.departuresDrawn`): the server names the departure at
 * every connection, so a row removed here (history wipe, retention) would otherwise come back.
 */
import type { IStorage } from '$lib/db/types';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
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

/** The notice ids already drawn on this device, by group. Empty when unreadable. */
function readDrawn(userId: string, log: (msg: string) => void): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.departuresDrawn(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((e): e is [string, string[]] => Array.isArray(e[1]))
    );
  } catch (e) {
    log(`[DEPARTED] drawn ids unreadable, a removed line may be drawn again: ${String(e)}`);
    return {};
  }
}

/**
 * Replaces `groupId`'s drawn ids. The caller keeps only ids the server still names, so the record is
 * bounded by the server's own per-group cap.
 */
function writeDrawn(
  userId: string,
  groupId: string,
  ids: string[],
  log: (msg: string) => void
): void {
  try {
    const next = { ...readDrawn(userId, log), [groupId]: ids };
    localStorage.setItem(ACCOUNT_KEY.departuresDrawn(userId), JSON.stringify(next));
  } catch (e) {
    log(`[DEPARTED] drawn ids not persisted, a removed line may be drawn again: ${String(e)}`);
  }
}

/**
 * Writes the line of every departure of `groupId` this device never drew. Safe to call at every
 * connection: a drawn or held one is skipped, and one departure failing does not cost the others.
 */
export async function drawDepartureNotices(
  deps: DepartureNoticeDeps,
  groupId: string,
  departures: readonly GroupDeparture[]
): Promise<void> {
  const short = groupId.slice(0, 8);
  const before = new Set(readDrawn(deps.userId, deps.log)[groupId] ?? []);
  const drawn: string[] = [];
  const isHeld = async (noticeId: string) =>
    Boolean(await deps.storage?.getMessage(groupId, noticeId, deps.deviceKeyB64));
  for (const departure of departures) {
    // Our own departure draws nothing, as on the live path.
    if (departure.userId.toLowerCase() === deps.userId.toLowerCase()) continue;
    if (before.has(departure.noticeId)) {
      drawn.push(departure.noticeId);
      continue;
    }
    try {
      if (!(await isHeld(departure.noticeId))) {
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
        // Remembered only once the store holds it: a row buffered for an unknown conversation is
        // still owed at the next connection.
        if (!(await isHeld(departure.noticeId))) continue;
      }
      drawn.push(departure.noticeId);
    } catch (e) {
      deps.log(
        `[DEPARTED] ${short}... departure ${departure.noticeId.slice(0, 8)} not drawn: ${String(e)} - the next connection tries again`
      );
    }
  }
  writeDrawn(deps.userId, groupId, drawn, deps.log);
}
