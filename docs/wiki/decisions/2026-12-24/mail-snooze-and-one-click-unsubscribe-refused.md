# The mail list: snooze and RFC 8058 one-click unsubscribe are refused (lead, 2026-12-24)

The last two items of the design benchmark of the Mail tab ([mail-client](../../mail-client.md#the-design-pass-2026-12-08)).
The "Unsubscribe" link itself is built, client side only. Both refusals follow the mailbox rule: the school
mailbox is never modified ("On ne modifie pas Partage, jamais").

**Snooze (Spark, Gmail) is refused.** Zimbra has no snooze, so it would need server side work on the school
mailbox. A device-local snooze is no way out: the mail would vanish from this client while every other client
(webmail, the school's own apps) still lists it, and it would not come back if the app is closed or reinstalled.
That hides mail on some clients and shows it on others, which breaks the charter's principle 2 (the essential is
never lost, [principes](../../../principes.md)). The gate that would lift it: a server side snooze on Partage, which is
not ours to build.

**RFC 8058 one-click unsubscribe is refused.** It means the app POSTing, on its own, to a URL written by the sender
of a mail, a stranger's server, with the account's network identity and no page shown. The `mailto:` entry (the user
presses Send) and the `https:` link (the user sees the page, behind the Safe Browsing gate) keep the user in the
loop. The `List-Unsubscribe-Post` header is therefore not read.
