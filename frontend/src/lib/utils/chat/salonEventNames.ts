/**
 * Whether a live `channel.updated` event may have RENAMED its salon, so that the device must re-read
 * the name from its own opened state record (sealed-names, slice E2b).
 *
 * A name in the payload is the server's plaintext, still sent while the server holds it. The device
 * does not wait for it to go: a rename event, or an id-only event (the shape once the server stops
 * carrying names), is the cue to read the record. An event that carried a write verdict or a write
 * policy and no name is an access change, never a rename, and costs no read (a rename carries no
 * verdict about writing, see `channelEventHandler.ts`).
 */
export function shouldRereadNames(event: {
  name?: string;
  viewerCanWrite?: boolean;
  writePolicy?: string;
}): boolean {
  if (event.name) return true;
  return typeof event.viewerCanWrite !== 'boolean' && !event.writePolicy;
}
