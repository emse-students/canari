### Fixed - an iPhone quick reply the server refuses for good says "not sent" instead of waiting forever

A reply to a conversation the account was removed from met an HTTP 403, was read as transient and retried for good with only a pending-sync notice. The iOS drain now classifies the answer with Android's table, parks a refused entry for the page to show failed, and plays the not-sent notice ([mobile](docs/wiki/frontend/mobile.md#a-quick-reply-the-server-refuses-for-good-is-told-not-sent-2026-12-14)).
