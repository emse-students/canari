## P2 - a community's photo is encrypted, once its names are sealed

target: 1.12.7

After [group-pictures-encrypted](group-pictures-encrypted.md) and the sealed community names E3 and E4 ([sealed state](p1-sealed-community-state-e2-the-readers-move-to-the-device.md)). Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 4).

**Mechanism decided.** Same as a group picture: client-side CEK, opaque blob, the key travels in the community's sealed state record (the writer is the member allowed to edit the community, read by every member on the device). A community that is publicly discoverable keeps a non-sealed card, since discovery needs a visible one: that is a separate question, to settle before building if any community is listed.

**Done when** the community photo object is ciphertext and the page's line about community photos is corrected.
