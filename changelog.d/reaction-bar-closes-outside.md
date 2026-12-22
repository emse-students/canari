### Fixed - the reaction bar closes on any touch outside it

The quick-reaction bar of a media send's full-screen viewer stayed over the picture for as long as the viewer was open, and the long-press sheet's bar survived the app going to the background. Both now register with one owner (`reactionBar.ts`): a touch outside, a reaction, or the page going hidden closes it, and a smiley button in the viewer brings it back ([media batch stack](docs/wiki/frontend/modules/media-batch-stack.md)).
