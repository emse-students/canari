## P3 - Reading owed - An author republishes their own post as an association (2026-11-29)

target: 1.10.1
reading-bucket: D
reading-also: C
reading-when: now
reading-fixtures: test officer account (Club Photo Fictif), a restricted-space reader
reading-procedure: Mi 9T, officer: republish as the association on one's own personal post; PASS = the card reads republished-by-association at once and no inbox request is sent. Stage a restricted-space personal post that a reader of that association could NOT see, republish it, read as that reader on a web seat; PASS = now visible. Withdraw the republication; PASS = the label goes.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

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

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On the Mi 9T (latest alpha), as a test account officer of a test association, open one of its own personal posts and choose 'Republier en tant que...'.
2. PASS: the card reads 'Republie par <association>' at once, and no request reaches an inbox.
3. Stage a post a reader of that association could NOT see before (a restricted-space personal post) and republish it; read it from that reader on a web seat. PASS: it is now visible to that reader.
4. Open the menu and withdraw it ('Retirer la republication de ...'). PASS: the label goes.
