# The two swipes of a mail row are a setting, every one undoable (owner, 2026-12-10)

Users asked for the left and right swipes of a mail row to be configurable. Settings > Preferences gets "Glisser vers la gauche" and "Glisser vers la droite", each one of: archive, delete, mark read / unread, flag / unflag, move to a folder, no action. Mechanism: [mail-client](../../mail-client.md) (Swipes).

**Defaults are today's swipe** (right = read / unread, left = archive), so nobody who does not touch the setting sees a change; an unreadable stored value reads as the default, never as "none".

**Delete in the Trash is a restore to the inbox, not a no-op and not a permanent delete.** A swipe is an easy gesture to make by mistake, so it never destroys; a no-op would leave the side feeling broken exactly where the reader swiped to clear mail. A restore is a move, so it keeps its undo, and it mirrors "archive" becoming "unarchive" in the archive folder.

**Storage is per device and account, in `localStorage`.** No mail preference syncs today (the Gravatar switch, the notification switch), and the school mailbox is never written for a UI preference; syncing would need a new server setting for a display choice (principle 7, simplicity). A new device starts on the defaults.

**Every swipe is undoable** (owner requirement). Moves already were, through the message-level `undoMove`; read / unread and flag / unflag had no undo and now do: the messages are read before the toggle, and the pill puts back exactly the ones the toggle changed, so a thread with one unread message of three is not made fully unread. When they cannot be read (offline) the undo is the inverse conversation toggle. The "Suivis" view, which offered no move undo, now does, since the undo already sends each message to its own origin folder. The pill is the existing `showUndoToast`, so it stays compatible with a pill held for its whole duration. Known gap: a move queued offline has no pill (its origin cannot be read).

The only mailbox changes are the actions the reader triggers, as before; the setting only chooses which existing action a swipe runs (principle 1).
