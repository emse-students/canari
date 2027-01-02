# The owner's answers of 2027-01-02: upload tickets, the PIN stays the default, windowing and X-Wing in 1.12.7, the key package filter, a daily intrusion report, RM-8 by a server fact

Charter principles 1 (your messages are yours), 2 (the essential is never lost), 3 (your attention is not for sale) and 7 (simplicity), [principes](../../../principes.md). Given to the lead on 2027-01-01 and 2027-01-02, before ten days of full autonomy.

1. **VSS sealing keys move to hybrid X-Wing in `1.12.7`** (2027-01-01): a security fix, allowed in the freeze, before the first real scheme. The MLS post-quantum migration itself stays a [plan](../../protocols/mls-post-quantum-migration-plan.md) for the Rootz successors.
2. **The native background upload uses a per-upload ticket from media-service**, bound to that upload and account, 24 h at most, parts and status only; completing and creating the post stay with the page ([hand-off](../../services/media-streaming-upload.md#the-hand-off-to-the-phone-when-the-app-is-left-android-2027-01-02-reversible)).
3. **The PIN stays the default unlock** (F4 of the [latency ranking](../../frontend/notification-to-conversation-latency.md) is closed).
4. **Long-thread windowing** (unload rows far above the viewport) is `1.12.7`, after the `1.12.6` stable, with a deep review and a Mi 9T reading.
5. **`KEY_PACKAGE_KIND_FILTER`**: count `old_only` read-only, switch on dev and read it on the Mi 9T, then production, with the figures before and after ([entry](../../backlog.d/mls-key-package-pool-and-device-admission.md)).
6. **A daily read-only intrusion report joins the morning report** (ssh failures, new authorized keys, unknown containers, unusual MiConnect admin logins, changed system files). A gap opens a private ticket. Nothing is installed on the DSI host.
7. **A reading failing the day before a stable**: fix, new alpha, read again, and the stable at most two days late (`1.12.6` by 11/01); the calendar after it is unchanged.
8. **A reading that needs a production test-account sign-in is considered PASSED**, now and for later readings of the same kind (the sealed-state writers' production half is the first: dev passed, production rows clean).
9. **RM-8, the "X left" line of an offline leave: the SERVER records a durable "left by themselves" fact** when the replayed leave lands, and each member draws the line from it (no epoch limit; one stable id, so an online leave is not drawn twice; the line rests on the server's word). Built in `1.12.7`.
10. **The Sky release with its backup encryption (Sky #245) is approved.**
11. **Work files left by the lead or an agent are deleted at the end of each chantier**, without asking again.
