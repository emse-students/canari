import { Log } from '$lib/utils/Log';

/**
 * WHETHER A MAIL SCREEN IS MOUNTED, reactive - the one fact the live list needs from the UI
 * (docs/wiki/mail-client-transport.md, "The live list"). The screen announces itself ({@link
 * markMailScreenOpen}, from its mount) rather than the watcher polling the route: a mounted
 * `MailScreen` IS the open Mail tab, so no path is parsed and nothing is timed. A leaf module (no
 * mail import) so the screen and the watch controller can both use it without a cycle.
 */
let open = $state(0);

/** Whether at least one Mail screen is mounted now. Reactive. */
export function mailScreenOpen(): boolean {
  return open > 0;
}

/** Announces a mounted screen; returns what the screen calls when it unmounts. */
export function markMailScreenOpen(): () => void {
  open += 1;
  Log.d('MAIL-WATCH', 'a mail screen is open');
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    open -= 1;
    Log.d('MAIL-WATCH', 'a mail screen closed');
  };
}
