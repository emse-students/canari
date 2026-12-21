### Changed - every remaining button and field (profile, calendar, auth, shared and the long tail) is the shared component, and the controls guard is now absolute

Zone 8 of 8 of the controls drain: the last 123 hand-drawn buttons and fields became `ui/Button`, `ui/Input` and `ui/Select`, the raw-controls ratchet file and its base comparison were deleted, and `controlsGuard.test.ts` now fails any `<button>`, `<select>` or text `<input>` outside `components/ui/` with no list to add to ([controls](docs/wiki/frontend/controls.md)).
