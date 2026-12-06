/**
 * The server's stable code for a queued edit written from a post that changed since (a 409 from
 * social-service, `posts/queued-edit.ts`): the edit names the text and the media ids it started from,
 * and a post that is no longer that is never overwritten. Its own module so a screen can import it
 * without the posts API.
 */
export const POST_EDIT_STALE = 'POST_EDIT_STALE';
