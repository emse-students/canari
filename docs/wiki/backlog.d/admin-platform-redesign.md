## Admin hub: one look on a phone and desktop, and one rollout switch (call relay) to retire later

target: 1.12.6

The hub, its sub-pages, the credentials row and the removal of every switch that qualified are built and
shipped ([admin-platform-redesign](../frontend/admin-platform-redesign.md), [decision](../decisions/2026-12-23/admin-platform-redesign.md);
removed: `live_replays_mode`, `checkpoint_skip_mode`, `call_answer_unlock_mode`, `group_calls_mode`; `push_mode`
retired earlier). Nothing is left to BUILD today. What is left:

1. **Reading owed - a look** at the hub and two sections on a phone and a desktop, light and dark, at a doubled
   root font. It needs the installed pre-release, so it is the lead's reading, not a build.
2. **`call_relay` is the one rollout switch left, and it must not be removed yet**: it is a real configuration
   with work left, so its clock starts the day its value is flipped for good in production; one stable later,
   remove it in its own pull request (code, column, Paraglide keys, the five-copy "agree" tests). Read the
   journal and `GET /api/version` on the estate first. `calls_mode`, `lives_mode`, `mail_mode` and the payment
   provider are kill switches and stay.

Delete this entry when the reading is taken and `call_relay` is either removed or reclassified as a standing
setting.
