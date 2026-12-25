### Fixed - a history answer the server redelivers after a restart is no longer reported as unsolicited

A page restarted mid-drain gets the frames it had already applied again, and the answers among them were logged at error as `no-open-ask`, the line a forged frame earns. A finished ask is now remembered as closed, so the copy is a debug `ask-already-closed` ([history answer addressing](docs/wiki/protocols/history-answer-addressing.md)). The rig's click recorder also stops calling a click on a re-rendered row a miss.
