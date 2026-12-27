### Fixed - the web server could not start after a shared chunk gained a Tauri import

`hex.ts` and `nativeMlsSession.ts` imported `@tauri-apps/api` statically; the bundler put them in a chunk the server evaluates at start, and the image has no node_modules (main's built-server check failed, nothing shipped). They now call the runtime bridge through `tauriInvoke.ts`, which imports no package, and a unit test holds the static import graph of `hooks.server.ts` free of Tauri at pull request time ([cicd](docs/wiki/cicd.md)).
