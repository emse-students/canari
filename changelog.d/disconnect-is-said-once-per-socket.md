### Fixed - a page leaving says `disconnect` to the gateway once, not twice

The page's departure and the screen's pause both sent the frame on one socket, and the gateway read the second as a client that stayed, ending the socket with a warning on every such reload; each socket now carries it once ([backlog](docs/wiki/backlog.d/p3-what-the-1-7-0-stable-day-log-read-left-unexplained-or-noisy.md)).
