import { accountHasNoSchoolMail, schoolMailAddress } from '$lib/stores/auth';
import type { MailContext } from './mailSession';

/**
 * THE ONE PLACE the mail session is wired to the signed-in Canari account
 * (docs/wiki/mail-client-transport.md#as-built---lot-2): its id, its device key, and its school
 * address - `schoolMailAddress()`, what MiConnect's `school_mail` claim named at the sign-in (lot 1),
 * which the mail sign-in PREFILLS (the member may type another, owner 2026-11-29) - and whether that
 * sign-in said the account can never have one (`accountHasNoSchoolMail()`, D10). Lot 3 builds the
 * session with this; tests stub `MailContext`.
 */
export function canariMailContext(userId: string, deviceKey: () => string | null): MailContext {
  return {
    userId,
    deviceKey,
    mailAddress: schoolMailAddress,
    noSchoolAddress: accountHasNoSchoolMail,
  };
}
