### Fixed - a reaction notification shows the person who reacted, in a group too

On iPhone a reaction showed the plain app icon and a purple "?" disc: the extension read a `title` key the payload never carries, so an actor with no nickname came out nameless. A reaction is now a communication notification like a message (the person's face, the group's name with the person as speaker), the nameless "?" disc is gone, and Android titles a group reaction with its group ([the page](docs/wiki/frontend/mobile.md#communication-notifications-owner-2026-11-21)).
