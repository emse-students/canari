### Fixed - the desktop preflight test-signs with the updater key, so a wrong password fails in seconds

The first desktop build (1.12.5-alpha.2) failed on all three legs at signing: "Wrong password for that key", found only after the compile. The preflight now signs a throwaway file ([desktop-app](docs/wiki/desktop-app.md#updates)).
