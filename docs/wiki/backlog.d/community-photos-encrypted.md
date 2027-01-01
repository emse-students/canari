## P2 - Encrypt a community photo so the server only sees a small thumbnail when the community is listed

target: 1.12.7

After the [sealed group pictures](../protocols/sealed-group-pictures.md) and the sealed community names E3 and E4 ([sealed state](p1-sealed-community-state-e2-the-readers-move-to-the-device.md)). Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 4).

**Mechanism decided (owner, 2026-12-30: "Chiffree, plus une miniature si listee").** The photo is ALWAYS sealed for members: client-side CEK, opaque blob, the key travels in the community's sealed state record (the writer is the member allowed to edit the community, read by every member on the device). A community that opts into being listed in the search also publishes a SMALL THUMBNAIL the server can read (the card a non-member sees needs one); a community that is not listed has none, and the server holds nothing of its picture but ciphertext. The thumbnail is a separate object, capped small, replaced and deleted with the photo and when the community stops being listed.

**Done when** the community photo object is ciphertext and the page's line about community photos is corrected.
