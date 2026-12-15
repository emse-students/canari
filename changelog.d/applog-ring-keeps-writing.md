### Fixed - the in-app log no longer stops for the rest of the session after one failed write

One failed write on screen ended the ring's writer until the app was killed (iPhone, 12 minutes of lines lost). It now keeps the lines, retries at the next write the app asks for, and the next boot says when a writer stopped and never resumed ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).
