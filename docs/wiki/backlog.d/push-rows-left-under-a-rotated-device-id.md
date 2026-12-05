## A push row left under a rotated deviceId keeps naming a token its device no longer owns

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

The one-owner rule ([sessions](../sessions.md)) deletes OTHER accounts' rows naming a token. It never reaches the SAME account's row under a previous `deviceId` (a reinstall or a device-key reset mints a new one) that still names the old token or `voipToken`: the same install then holds two rows, and a push or a ring is sent twice or to a token FCM/APNs has since retired. Decide the rule (delete the same user's other-device rows naming the same token, which no two installs share), measure how many such rows prod holds with one `GROUP BY "userId", token HAVING count(*) > 1`, and add the test.
