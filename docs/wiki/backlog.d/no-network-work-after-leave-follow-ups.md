## P2 - background sweeps still owed to the one visibility state: search indexing and media prefetch

target: 1.10.1

The 2026-12-09 fix ([offline-and-weak-network](../frontend/offline-and-weak-network.md#no-network-work-starts-or-keeps-its-deadlines-armed-after-the-app-leaves-the-screen-2026-12-09)) gates the refresh, the STRAY pass and the owed-archive replay on `isAppOnScreen`, and marks every in-flight cut. Not yet audited for a start while hidden: search indexing and media prefetch. A media download cut by the suspension is classified but not replayed at the return; the card's Retry still draws it. Done when each either does not start off screen or is shown never to.
