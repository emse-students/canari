## P3 - A jump to an old message loads a window around it, not the distance to it

target: 1.10.2

The attachments tab jump (`ChatArea.jumpToMessage`, [chat](../frontend/modules/chat.md#an-attachments-tab-item-opens-its-message-2026-12-11)) tells a deleted message in ONE store read, then reaches a stored one through the thread's contiguous older-history paging. That ends by proof at any conversation size, but its memory cost is the distance to the message (every page between is decrypted and held), the same as scrolling up to it.

The O(1) shape is a window around the message: `getMessage` for its key, one page below it and one above it (a store read "newer than a key" does not exist in either backend yet), merged into the conversation, with the newer-side gap made explicit in the thread (the cursor `oldestPageKey` and every live append assume the held rows are contiguous to the tail, so a detached window needs its own "load newer" and "back to latest" affordance). Build both store reads, the gap state and its tests together, or not at all.

**The window would serve BOTH callers.** The attachment tap and the search hit (in-thread search, universal search) share `navigateToMessageEnsureLoaded`, so one window mechanism replaces the paging for both. **Search lost its cap in the attachments PR (#4748):** the loop used to stop after 120 pages (about 6000 rows), wrongly giving up on a hit deeper than that; it now ends by proof (message held or store exhausted), so a search hit that deep is reached, at the memory cost of the distance to it. The window removes that cost for both.
