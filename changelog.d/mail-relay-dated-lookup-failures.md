### Changed - the mail relay dates its name-lookup failures

After a deploy the first minutes of Mail could answer 502 because the container could not resolve the school server's name (about five minutes on 1.12.2, cause unexplained). The gateway now does one lookup at start and logs its result, and every later lookup failure logs the seconds since start, so the next deploy gives the time to the first resolution. Nothing gates a release on it ([reading](docs/wiki/mail-client-transport.md#the-upstream-name-fails-to-resolve-for-minutes-after-a-deploy-2026-12-24-open)).
