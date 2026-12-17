# An unnamed group is drawn by its members everywhere

Owner, 2026-12-09: a group with no name shows a stack of its members' faces (two, ringed with the
surface colour) and the first names of its members as its title, the reader excluded, "et N autres"
past three - in the list row, the conversation header (desktop and phone pill), the group panel, the
global search and both share pickers. One avatar component (`GroupAvatar`, `unnamed`) and one title
resolver (`resolveConversationListPresentation`); a named group keeps its own. Principle 1: composed
on the device from what it already holds. Mechanism:
[chat](../../frontend/modules/chat.md#an-unnamed-group-no-name-stored-the-members-first-names-drawn).

**The native glass pill (closed 2026-12-17):** `renderedAvatarPng` (`avatarBitmap.ts`) now paints the same two-face stack, the second face ringed by a transparent gap so the glass shows through, instead of the first member's face only.
