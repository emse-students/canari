### Docs - the empty transcript of a group joined by Welcome is fixed since 1.5.0, its dev replay is now a reading

The cause (a DM header teardown re-evaluating the pane's derived) was fixed in #2618; no sibling teardown reads a prop, and the OFF-2 rig row needs its group creation mended before it can replay
([architecture](docs/wiki/frontend/architecture.md#a-teardown-sees-the-values-its-effect-saw-and-a-derived-read-there-keeps-them-2026-10-27)).
