## P3 - Group pictures: keep the picture key encrypted on the device, and revisit failed releases

target: 1.12.7

Two leftovers of [sealed group pictures](../protocols/sealed-group-pictures.md), found by the review of 2026-12-30 and deliberately not folded into that pull request:

- **The picture key sits in the clear in the local row.** `conversations.image_ref` (SQLite) and the IndexedDB row hold the key material beside the id, as the name and the read marks do, while an attachment's key is inside its encrypted message payload. Move it inside an encrypted payload keyed by the device key. The conversation storage API (`saveConversation`, `getConversation`, the list reads) carries no device key today: it has to be plumbed through every caller, or the key held in a small encrypted side table keyed by conversation id.
- **A failed release is logged and never revisited.** When the server cannot hand a replaced (or losing) sealed picture back to the idle clock, the object stays `archive`, listed in an error line with its id. A durable fix is a small `release owed` table written before the row, settled by the existing 15 minute job (`reapAvatarPins`) once no group row names the id; it needs an entity, an erasure-coverage entry and its tests.
