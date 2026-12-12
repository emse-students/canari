## P3 - A late write after a visitor-ended clear leaves an empty store

target: 1.10.2

Met on dev `1.10.1-alpha.4` ([readings](../device-readings-1-10-1-web-b2.md)): when a passing-computer
session is ended by its deadline in an OPEN tab, `clearAuth('visitor-ended')` erases the local copy but
an empty IndexedDB database (all stores empty except a meta row) and a `history_last_connected:<user>:<device>`
localStorage key are written about 140 ms after the clear. No message content, but the promise of a
passing computer is that nothing of the account stays. The closed-browser path leaves nothing.

Fix: find the writer that runs after the clear (the history-last-connected stamp and the store open)
and gate it on the session still being live; a test that ends a visitor session and asserts the origin
holds no per-user key afterwards.
