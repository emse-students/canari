### Fixed - the rig no longer calls an unobserved mouse click a landed one

`openConversation` aimed again only after a miss or a re-render, so a click the page never saw read as "the application opened nothing" (HEAL-REVOKE-5 on dev). It now aims again on an unobserved mouse click; HEAL-REVOKE-5 passes on dev and its backlog entry is deleted ([campaign page](docs/wiki/cross-client-campaign-1-4-1.md#heal-revoke-5-2026-12-23-fail-and-the-failure-is-not-only-the-instruments)).
