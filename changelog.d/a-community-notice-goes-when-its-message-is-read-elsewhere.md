### Fixed - a community notice on the phone goes when its last message is read on another device

A salon message read on arrival on the web left its banner on the phone until a newer message was read or the owner wrote: the silent `channel_read` push beat the banner's own post by about 35 ms and carried no mark, so the post that followed was not refused. The push now carries `readAt`; the phone records it, refuses a later post at or below it and keeps a banner holding a newer line ([the rule](docs/wiki/frontend/mobile.md#a-salon-notice-goes-when-its-message-is-read-elsewhere-2026-12-06)).
