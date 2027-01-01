## P2 - Encrypt the picture of a group chat so the server holds only ciphertext

target: 1.12.6

Group pictures are readable by the server today and often show real people. Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 4: groups first). The reserve-before-write pinning of group pictures (#5538) is the base.

**Mechanism decided.** Encrypt the picture client-side with a fresh CEK exactly as a conversation attachment is (AES-256-GCM, opaque blob uploaded to media), and carry the CEK and media id in the group's sealed state record, which members already read on the device ([sealed names](../protocols/sealed-names.md)); the server keeps only the blob. An older build shows the initials disc.

**Done when** the stored object is ciphertext, a member added later still sees the picture (key in the sealed record), a removed member's rotation re-keys it, and the user-guide page says the server no longer sees group pictures. Community photos are [their own entry](community-photos-encrypted.md).
