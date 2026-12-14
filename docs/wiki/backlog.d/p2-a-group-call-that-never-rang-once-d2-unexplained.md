## P2 - a group call that never rang once (D2, unexplained)

target: 1.10.4


**What is known.** One occurrence during the 2026-12-14 dev mesh readings ([readings](../device-verification.md#the-group-call-mesh-readings-of-2026-12-14-on-dev)): a group call was placed and one callee never rang. Otherwise unexplained: no cause found, not reproduced.

**What the next occurrence needs, so that it can be explained and not guessed at:** the server's ring and push log lines for that call id (the `call_ring` and `[PUSH_SEND]` lines of chat-delivery and the call service's ring, by call id), and the callee's app log around the same time (the `[Call]` lines: whether the ring frame arrived, and what the handler decided). Note the call id and the time at the moment it happens.
