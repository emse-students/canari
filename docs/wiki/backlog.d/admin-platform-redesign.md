## Admin hub: one look on a phone and desktop, and one rollout switch (call relay) to retire later

target: 1.12.6

The hub, its sub-pages, the credentials row and the removal of every switch that qualified are built and
shipped ([admin-platform-redesign](../frontend/admin-platform-redesign.md), [decision](../decisions/2026-12-23/admin-platform-redesign.md);
removed: `live_replays_mode`, `checkpoint_skip_mode`, `call_answer_unlock_mode`, `group_calls_mode`; `push_mode`
retired earlier). Nothing is left to BUILD today.

### Reading owed - the doubled-font re-read and a desktop look at the admin hubs on the next alpha

The look at the hub and two sections passed in light and dark on the Mi 9T on 2027-01-02. The doubled-font look
(Android `font_scale` 2.0) failed there: the header icon tile of /admin and /admin/platform was squashed into a
sliver, and row descriptions and breadcrumbs were cut. Fixed since
([as built](../frontend/admin-platform-redesign.md#3-as-built)). **Read 2027-01-02, `1.12.6-alpha.5`, Mi 9T at `font_scale` 2.0: PASS** on /admin, /admin/platform and the maintenance section (square icon tiles, rows and breadcrumb wrap, middle fold kept, nothing cut). **Left:** one desktop look at the hub and two sections (the lead, on the web).

### The one rollout switch left

**`call_relay` must not be removed yet**: it is a real configuration with work left, so its clock starts the day
its value is flipped for good in production; one stable later, remove it in its own pull request (code, column,
Paraglide keys, the five-copy "agree" tests). Read the journal and `GET /api/version` on the estate first.
`calls_mode`, `lives_mode`, `mail_mode` and the payment provider are kill switches and stay.

Delete this entry when the reading is taken and `call_relay` is either removed or reclassified as a standing
setting.
