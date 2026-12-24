/**
 * The name of a referent's PC database, alone in its file so the account wipe can name it without
 * loading the core (`accountIndexedDbNames`).
 */
const DB_PREFIX = 'CanariDBVssPc_';

/** The PC's database for `userId` - also what the account wipe deletes. */
export function vssPcDbName(userId: string): string {
  return DB_PREFIX + userId;
}
