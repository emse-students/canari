# A link shows where it goes: its address in the text, the page name on its card (owner, 2026-12-13)

Charter: principle 1 (your messages are yours - a reader is entitled to see what a message sends them to). Hiding a link's destination behind a word ("Lien", "Publication") is what phishing relies on, so it is refused.

Decided:

1. **In message text** (chat bubbles, salons, comments, posts: the one shared `AppLink`), a URL shows its SHORTENED address, `shortUrlForDisplay` in `frontend/src/lib/utils/linkDisplay.ts`: no scheme, `www.` dropped, host + non-default port + path + query, no hash, no trailing slash. The HOST is NEVER clipped and wraps if long (its end is the registrable domain: a fade would show `accounts.google.com.sign-in...` for a link going to another domain); only the path and query after it stay on one line and fade (`.text-fade`, [decision](../2026-12-10/one-line-text-fades-never-an-ellipsis.md)), 28 characters wide, 80 kept. A non-http(s) or relative href is shown as typed, bounded to 80. The full URL stays in the `title` and the `aria-label`. An internationalised host is shown in its punycode (`xn--`) form and is never decoded, so a lookalike of another domain reads as the unrelated ASCII name it is; a userinfo part (`good@evil`) is never shown, so the host displayed is the host reached.
2. **The card of an in-app link** names the PAGE: one route-label table (`ROUTE_LABELS` in `publicAppUrl.ts`, Paraglide fr/en), e.g. "Reservations" for `/bookings`. The subtitle stays "Ouvrir dans Canari". Entity cards keep their own title (form, association, profile, invite). When the target did not answer for this reader (403/404) the card says "Lien", never a kind of thing or a name the reader cannot see.
3. Target 1.10.2.

Not done here: a salon or a community resolved from local stores ("# salon - community"). The card names the page kind; a name from a local store is a follow-up if the owner wants it.
