import { NotAGroupMemberError } from '$lib/mls-client/mlsDeliveryApi';
import { MlsHostCallError } from '$lib/mls-client/mlsHost/mlsHostPort';

/**
 * Whether `error` is the delivery service answering "you are not a member of this group" (403),
 * wherever the MLS client runs.
 *
 * IN PROCESS the client throws {@link NotAGroupMemberError}. Behind the MLS worker port the class
 * does not cross: the page meets a {@link MlsHostCallError} whose `refusal` is the typed code the
 * error carried (`portCode`, read by `typedRefusalOf` where the worker turns the throw into an
 * outcome). A caller that matched `instanceof NotAGroupMemberError` alone would see "some failure"
 * once the client moves to the worker, and silently fall back to the gap ladder. Matched on the
 * code, never on the error's name or message.
 */
export function isNotAGroupMember(error: unknown): boolean {
  return (
    error instanceof NotAGroupMemberError ||
    (error instanceof MlsHostCallError && error.refusal === 'not-a-group-member')
  );
}
