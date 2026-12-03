## P3 - Reading owed - an author republishes their own post as an association (2026-11-29)

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

Built: on their own personal post, an author holding `POST_AS_ASSO` sees "Republier en tant
que...", picks the association and the card shows "Republie par X" at once; no request reaches an
inbox ([D38b amended](../profiles-and-access.md#d38b-amended---the-author-republishes-their-own-post-as-an-association-2026-11-29)).
Proven by the integration and component tests only.

The reading that closes it, on the `1.8.5` pre-release (web and one phone), with a test account that
is an officer of a test association: open one's own personal post, republish it as that
association, see "Republie par" on the card, see the post from a reader of that association who did
not see it before, and withdraw it from the menu.
