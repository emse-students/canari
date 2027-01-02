## P2 - Link safety and link previews: one check against Google on dev after the privacy change

target: 1.12.6

**Taken on the web on 2027-01-02 (`1.12.6-alpha.6`): the Google half could not pass, dev has no key** ([reading](../services/chat-delivery-link-privacy.md#the-live-check-on-dev-2027-01-02)). The sender-side preview half passed and is recorded there.

**Blocked on the owner:** create the secret `DEV_GOOGLE_SAFE_BROWSING_API_KEY` in the `development` environment (`infrastructure/MIGRATION.md`); the next deploy of dev carries it.

**Left to take, by the lead, after that deploy:** on dev, send `https://testsafebrowsing.appspot.com/s/phishing.html` in a conversation and tap the link: the danger confirmation appears; cancel it. Send `https://example.com/` and tap it: no confirmation. Then read the chat-delivery log of the same minute: `POST /api/mls/link-safety/hashes` answered 201 for both, **no `[LINK_SAFETY_HASHES] no answer from Google` WARN** and no `[SAFE_BROWSING]` ERROR (a Google 400 or 401/403 means the v4 `fullHashes:find` request shape or the key is wrong). PASS deletes this entry. FAIL means the check is dead and fails open: fix before the stable.

No pull request can reach Google ([the privacy change](../services/chat-delivery-link-privacy.md#link-safety-by-partial-hash-owner-2026-12-30)), so this reading is what proves the live endpoint accepts the request.
