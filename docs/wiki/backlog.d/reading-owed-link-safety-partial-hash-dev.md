## P2 - Reading owed - dev: the partial-hash link check flags a known phishing page

target: 1.12.6

reading-bucket: E
reading-when: next-alpha
reading-procedure: On dev, signed in on the Mi 9T (or the web), send yourself `https://testsafebrowsing.appspot.com/s/phishing.html` in a conversation and tap the link: the danger confirmation appears; cancel it. Send `https://example.com/` and tap it: no confirmation. Then read the chat-delivery log of the same minute: `POST /api/mls/link-safety/hashes` answered 200 for both, and no `[SAFE_BROWSING]` ERROR line (a Google 400 or 401/403 there means the v4 `fullHashes:find` request shape or the key is wrong, and the daily `[SAFE_BROWSING] refusals=N` counts it). PASS deletes this entry. FAIL means the check is dead and fails open: fix before the stable.

Built in [the privacy PR](../services/chat-delivery-security-and-link-preview.md#link-safety-by-partial-hash-owner-2026-12-30): the device sends only 4-byte SHA-256 prefixes of the link's canonical expressions and compares the returned full hashes itself. Its unit tests assert Google's published canonicalisation and expression examples, but nothing in a pull request can reach Google, so this one reading on dev is what proves the live endpoint accepts the request. Ships in the version it merges into: `1.12.6` when it merges after the 1.12.5 cut (main is `1.12.5-alpha.3` today), which is what the privacy policy and the legacy entries say.
