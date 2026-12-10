## P3 - Reading owed - An author republishes their own post as an association (2026-11-29)

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

Built: on their own personal post, an author holding `POST_AS_ASSO` sees "Republier en tant
que...", picks the association and the card shows "Republie par X" at once; no request reaches an
inbox ([D38b amended](../profiles-and-access.md#d38b-amended---the-author-republishes-their-own-post-as-an-association-2026-11-29)).
Proven by the integration and component tests only.

The reading that closes it, on the `1.8.5` pre-release (web and one phone), with a test account that
is an officer of a test association: open one's own personal post, republish it as that
association, see "Republie par" on the card, see the post from a reader of that association who did
not see it before, and withdraw it from the menu.

**2026-12-02, `1.8.5-alpha.3`, web ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): the web half PASSES except "a reader who did not see it before".** The author of a personal post (an officer of "Club Photo Fictif", the only association offered) used "Republier en tant que...": the card read "Republie par Club Photo Fictif" at once and the menu then offered "Retirer la republication de Club Photo Fictif"; that withdrawal removed the label. The post was already in every test reader's feed before the republish (a public personal post), so the "newly visible to an association reader" case could not be isolated. The phone half is owed.
