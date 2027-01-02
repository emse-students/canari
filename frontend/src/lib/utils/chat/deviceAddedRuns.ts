import type { ChatMessage } from '$lib/types';
import type { MessageGroup } from '$lib/utils/messageGrouping';
import { isMessageGroupRow } from '$lib/utils/messageGrouping';
import { deviceAddedLineUser, isDeviceAddedLine } from './listPreview';
import { Log } from '$lib/utils/Log';

/** Whether a row is a device notice line ("X added a device"). */
function isDeviceLine(group: MessageGroup | undefined): boolean {
  return group !== undefined && isMessageGroupRow(group) && isDeviceAddedLine(group.message.id);
}

/**
 * Whether two device lines are drawn as one sentence: the same user (the thread words the line from
 * the id, so two stored languages draw alike), or the same stored text where the id names none.
 */
function sameSentence(a: ChatMessage, b: ChatMessage): boolean {
  const user = deviceAddedLineUser(a.id);
  return user !== null ? user === deviceAddedLineUser(b.id) : a.content === b.content;
}

/**
 * A BURST OF IDENTICAL DEVICE LINES IS DRAWN ONCE.
 *
 * "X added a device" is written once per device KEY (`deviceAddedLineId`), and the text does not
 * name the device, so a contact who re-enrols again and again (a bench phone reinstalled, a reset
 * account) leaves a wall of the same sentence (about 20 in one DM on the 2026-12-25 reading).
 * Consecutive device lines about the same user, only time separators between them, are one row: the
 * LAST of the run stays (it carries the latest date) with the separator just before it; the earlier
 * lines and the separators between them are not drawn. The messages themselves are untouched: this is a view.
 */
export function collapseDeviceAddedRuns(groups: readonly MessageGroup[]): MessageGroup[] {
  const out: MessageGroup[] = [];
  let hidden = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    if (isDeviceLine(group) && isMessageGroupRow(group)) {
      let j = i + 1;
      while (j < groups.length && groups[j].type === 'time_separator') j++;
      const next = groups[j];
      if (
        j < groups.length &&
        isDeviceLine(next) &&
        isMessageGroupRow(next) &&
        sameSentence(group.message, next.message)
      ) {
        hidden++;
        // Resume on the LAST separator before the kept line, so it keeps its own time.
        i = j > i + 1 ? j - 2 : i;
        continue;
      }
    }
    out.push(group);
  }
  if (hidden > 0)
    Log.d('deviceNotice', `${hidden} repeated device-added line(s) folded in the thread`);
  return out;
}
