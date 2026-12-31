### Fixed - opening a post no longer crashes the page (`effect_update_depth_exceeded`)

The post page's effect called `markPostRead`, which reads and writes its own state, so it re-ran on its own write and queued thousands of owed bell-read writes; the effect now tracks the post id only and `markPostRead` owes nothing when no row of the post is unread ([postNotifStore](frontend/src/lib/stores/postNotifStore.svelte.ts)).
