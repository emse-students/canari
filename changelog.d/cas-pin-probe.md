### Added - a probe that measures whether the school CAS pins a sign-in to the browser

`tools/cas-pin-probe/` runs controlled sign-ins in a real browser, changing the user-agent or the address mid-flow beside a control and a deliberate refusal; on 2026-12-23 it showed the school's `pin-to-session=false` in force in production ([cas-callback-state](docs/wiki/infrastructure/cas-callback-state.md)).
