import { resolve } from '$app/paths';
import { goto } from '$app/navigation';
import { getSavedUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';
import { requestDirectConversationWith } from './pendingChatOpening';
import { noteReaderGesture } from './readerGesture';

/**
 * THE "MESSAGE" ACTION OF A PERSON, wherever a person is shown (the profile page, the directory's
 * contact card): asks the chat page for the DM with them - found, or created when there is none -
 * and goes there.
 *
 * It names a PERSON, never a conversation: the chat page resolves the DM itself
 * (`pendingChatOpening.ts`); handed over as a conversation key, a user id opened nothing. The ask
 * carries who made it, so an account signed in after this tap never acts on it. Returns whether the
 * ask was made (false with no signed-in account, said in the log).
 */
export function openDirectMessage(peerUserId: string): boolean {
  if (!peerUserId) return false;
  const owner = getSavedUserId();
  if (!owner) {
    console.warn('[CHAT] "Message" pressed with no signed-in account - nothing is asked');
    return false;
  }
  Log.d('CHAT', '"Message": asking the chat page for the DM with this person');
  // The reader's gesture first: anything older that could still open on its own gives way.
  noteReaderGesture({ label: 'a DM', from: 'pending-open', releaseLanding: true });
  requestDirectConversationWith(owner, peerUserId, sessionStorage);
  void goto(resolve('/chat'));
  return true;
}
