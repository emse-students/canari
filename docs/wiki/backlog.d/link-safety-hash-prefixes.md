## P2 - an opened link is checked by partial hash prefixes, so neither this server nor Google gets the address

target: 1.12.6

Today `security.controller.ts` takes the full URL of a link the member opens and asks Google Safe Browsing (`safe-browsing.ts`), so the address of a link shared in an encrypted conversation reaches this server and Google. Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 2).

**Mechanism decided.** Use the Safe Browsing Update API's model: the client canonicalises the URL, derives the suffix/prefix expressions, hashes each with SHA-256 and sends only the first 4 bytes of each hash; the server relays the prefixes (it cannot recover an address from them) and answers the full hashes that match; the client compares the full hashes locally and decides. The server may cache full-hash answers per prefix, never per address. The old `link check` route keeps answering for older builds until the floor passes the release, then goes (a [legacy](../legacy-compatibility.md) entry in the same pull request).

**Done when** no request body of the link check carries a URL, a test pins it by mutation, [what the server sees](../../user-guide/ce-que-voit-le-serveur.md) loses the Safe Browsing line, and the register row naming it changes with the page.
