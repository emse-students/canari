### Fixed - a phone that lost the answer of its last token rotation is no longer signed out as a thief

A phone suspended with its refresh in flight came back hours later with the token it had sent, and the 60 s grace read it as a replay: nine sessions signed out in 48 h on production. The previous token is now answered until the current one is proven received (the first use of the access token minted beside it), a fact instead of a clock ([sessions](docs/wiki/sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)).
