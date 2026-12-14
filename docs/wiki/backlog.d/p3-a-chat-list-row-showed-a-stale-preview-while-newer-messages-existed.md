## P3 - a chat list row showed a stale preview while newer messages existed (Mi 9T, 2026-12-14)

target: 1.10.4

Seen once during the readings of `1.10.3-alpha.1` ([readings](../device-verification.md)): on the Mi 9T a conversation row showed an old preview ("Canal E2E établi.") while newer messages were in the conversation. An observation, not yet a defect: not reproduced and no cause known. What the next occurrence needs: the row's conversation id, whether the preview refreshed on opening the conversation or after a restart, and the app log around the newer messages' arrival (the preview update path of the list).
