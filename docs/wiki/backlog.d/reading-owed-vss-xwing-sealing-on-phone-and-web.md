## P1 - Reading owed - Reports sealed with the post-quantum key: card scan, deposit from web and phone, referent read

target: 1.12.7
deferred: 2027-01-01 owner-decision: the owner targeted this change at 1.12.7, so its readings are taken on that version's pre-release
reading-bucket: D
reading-also: E C
reading-when: next-alpha
reading-procedure: On dev with a pre-release carrying it, create a DEMONSTRATION scheme (an older one is refused as `retired-format`). (1) The Mi 9T signs the genesis as root. (2) The iPhone joins: it scans the invitation, then shows its card in parts; the Mi 9T scans it and signs. Do it once the other way round (a second scheme, iPhone as root). PASS: each card is taken within 15 s, and the team page lists both. (3) File one report from a browser (web, signed out) and one from the phone app, each with a follow-up code. (4) The Mi 9T and the iPhone both open the two reports and answer; the code reads the answer on the web. (5) Team page: the old scheme, if one exists, is not listed. PASS = all five. Record the time each card scan took and the time from "Send" to "filed" on the phone.
reading-fixtures: a demonstration scheme on dev, two bench phones, two test accounts

Built: every VSS seal is X-Wing ([vss-sealing](../protocols/vss-sealing.md)), unit-tested in Rust and on the server.
What no test shows: that a phone camera takes the card shown [in parts](../protocols/vss-referent-devices.md#a-card-is-shown-in-parts)
from a phone screen, and that the phones and browsers run ML-KEM. The referent's read ON A PC has no screen
yet: it is part of [the PC slice](p2-vss-referents-on-a-pc-opening.md).
