### Fixed - the "Legende" and "Raccourcir" chips no longer overlap on a video thumbnail, and the drag-and-drop patch installs cleanly

The trim chip now sits above the caption chip instead of beside it, so both can be pressed on a narrow thumbnail. The `svelte-dnd-action` patch had hunk offsets about 20 lines off and landed inside an object literal on a fresh install, breaking `vite build`; it is regenerated and a test parses the installed bundles ([development](docs/wiki/development.md)).
